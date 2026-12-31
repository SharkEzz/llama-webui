import { WsMessage, WsPing, WsPong } from '@llama-webui/shared';
import {
  Clock,
  Context,
  Deferred,
  type Duration,
  Effect,
  Layer,
  Metric,
  Number as Num,
  Option,
  PubSub,
  Ref,
  Schema,
  String as Str,
  SynchronizedRef,
} from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { Socket } from 'effect/socket';
import { AppInfo } from '../config/AppInfo.ts';
import { Guarded } from '../http/Guard.ts';
import { WsMetrics } from '../runtime/Metrics.ts';
import { Shutdown } from '../runtime/Shutdown.ts';

/** Pings a client may leave unanswered: at the next tick it is closed with 4000 `heartbeat`. */
const MAX_MISSED = 2;

/**
 * The characters of text a client may have waiting before one more message closes it with 4001 `too slow`: a page
 * that reconnects reads the current state again, where a message dropped (a log line, a point of the charts) would be
 * a hole it does not know of. What waits is thus this and one message at most, however large.
 */
const MAX_BACKLOG = 4 * 1024 * 1024;

/** How long the stop waits for the clients to be sent what the shutdown steps published. */
const FLUSH_TIMEOUT = '500 millis';

/** Published after the shutdown steps: a client that takes it has been sent every message published before it. */
const Flush: unique symbol = Symbol('WsHub.Flush');

const encode = Schema.encodeEffect(Schema.fromJsonString(WsMessage));

/**
 * A published message, encoded once by `publish` for every client when one is connected: the text, or null when no
 * client was counted then (each client that still gets it encodes it itself: one subscribed meanwhile, the greeting).
 */
interface Outgoing {
  readonly message: WsMessage;
  readonly text: string | null;
}

/** A connected client, as the hub sees it. */
interface Client {
  /** Completed once it took `Flush` (or left). */
  readonly flushed: Deferred.Deferred<void>;
  /** The characters published to it and not written to its socket yet. */
  readonly backlog: Ref.Ref<number>;
  /** Completed when a message is published while its backlog is over the limit: it is then closed. */
  readonly tooSlow: Deferred.Deferred<void>;
}

/** What a message adds to a backlog: nothing for one that no client was counted for. */
const sizeOf = (out: Outgoing): number => out.text?.length ?? 0;

/** A message that does not encode (a number that is not finite…) is a bug of what published it: logged, not sent. */
const encodeOrLog = (message: WsMessage): Effect.Effect<Option.Option<string>> =>
  encode(message).pipe(
    Effect.asSome,
    Effect.catch((error) =>
      Effect.as(Effect.logError(`a ${message.type} message does not encode: not sent`, error), Option.none<string>()),
    ),
  );

/** What a client may send: anything else, JSON or not, is ignored. */
const decodeClient = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Union([WsPing, WsPong])));

/**
 * The push channel of `/ws`: every connected client gets each published message. A client that connects gets `hello`,
 * then the last `snapshot` published (none before the first tick), then what is published after it.
 */
export class WsHub extends Context.Service<
  WsHub,
  {
    /** Sends a message to every connected client; a `snapshot` is also kept for the clients that connect later. */
    readonly publish: (message: WsMessage) => Effect.Effect<void>;
    /** The number of connected clients. */
    readonly size: Effect.Effect<number>;
    /** The life of one client on its upgraded socket, until it closes: what the `/ws` route runs. */
    readonly attach: (socket: Socket.Socket) => Effect.Effect<void>;
  }
>()('@llama-webui/app/server/ws/WsHub') {
  /**
   * The hub, pinging each client every `pingInterval` and closing one that has more than `maxBacklog` characters
   * waiting (4 Mi by default). Its own shutdown step, registered when it is built (so it runs after the steps of the
   * services built on it), waits until each client has been sent every message published so far, at most 500 ms: the
   * HTTP server's 1001 then comes after them.
   */
  static readonly layerWith = (options: { readonly pingInterval: Duration.Input; readonly maxBacklog?: number }) =>
    Layer.effect(
      WsHub,
      Effect.gen(function* () {
        const { pingInterval, maxBacklog = MAX_BACKLOG } = options;
        const info = yield* AppInfo;
        const shutdown = yield* Shutdown;
        const pubsub = yield* PubSub.unbounded<Outgoing | typeof Flush>();
        // A native set: Effect's `HashSet` compares structurally, and two clients that just joined are equal there.
        const clients = yield* Ref.make<ReadonlySet<Client>>(new Set());
        // The last snapshot published, sent to a client right after its hello: the monitor ticks every second or
        // more, and a page would wait that long for its first values. Published and kept in one step under its lock,
        // and read in the step that subscribes a client: the client gets it then every message published after it,
        // none twice and none missed.
        const lastSnapshot = yield* SynchronizedRef.make<Option.Option<Outgoing>>(Option.none());

        yield* shutdown.before(
          Effect.gen(function* () {
            const waiting = yield* Ref.get(clients);
            yield* PubSub.publish(pubsub, Flush);
            // A finalizer runs uninterruptibly: the wait is made interruptible for the timeout to end it.
            yield* Effect.forEach(waiting, (client) => Deferred.await(client.flushed), {
              concurrency: 'unbounded',
              discard: true,
            }).pipe(Effect.interruptible, Effect.timeout(FLUSH_TIMEOUT), Effect.ignore);
          }).pipe(Effect.withSpan('WsHub.flush')),
        );

        /** Subscribes a client then counts it, for the life of the scope: a flush that waits for it is in its queue. */
        const join = Effect.fnUntraced(function* (client: Client) {
          const subscription = yield* PubSub.subscribe(pubsub);
          yield* Effect.acquireRelease(
            Ref.updateAndGet(clients, (set) => new Set(set).add(client)).pipe(
              Effect.flatMap((set) => Metric.update(WsMetrics.clients, set.size)),
            ),
            () =>
              Ref.updateAndGet(clients, (set) => {
                const rest = new Set(set);
                rest.delete(client);
                return rest;
              }).pipe(
                Effect.flatMap((set) => Metric.update(WsMetrics.clients, set.size)),
                Effect.andThen(Deferred.succeed(client.flushed, undefined)),
              ),
          );
          return subscription;
        });

        /** Adds `size` to what waits for a client; one already over the limit is reported too slow. */
        const enqueued = (client: Client, size: number) =>
          Ref.getAndUpdate(client.backlog, (waiting) => waiting + size).pipe(
            Effect.flatMap((waiting) =>
              waiting > maxBacklog ? Deferred.succeed(client.tooSlow, undefined) : Effect.void,
            ),
          );

        const attach = Effect.fn('WsHub.attach')(
          function* (socket: Socket.Socket) {
            // The handshake answer leaves when the reader is acquired: before the first write.
            const pull = yield* Socket.readerString(socket);
            const { write } = yield* socket.writer;
            // A write to a socket that just closed fails: the reader sees the close and ends the client.
            const sendText = (text: string) =>
              Effect.ignore(write(text)).pipe(
                Effect.andThen(Metric.update(WsMetrics.sent, 1)),
                Effect.andThen(Metric.update(WsMetrics.sentBytes, text.length)),
              );
            const send = (message: WsMessage) =>
              Effect.flatMap(encodeOrLog(message), Option.match({ onNone: () => Effect.void, onSome: sendText }));
            /** A published message: its text when `publish` encoded it, else encoded here. */
            const sendOut = (out: Outgoing) => (out.text === null ? send(out.message) : sendText(out.text));
            const client: Client = {
              flushed: yield* Deferred.make<void>(),
              backlog: yield* Ref.make(0),
              tooSlow: yield* Deferred.make<void>(),
            };
            // Joined under the lock of `publish`: every message in its queue was added to its backlog.
            const [messages, greeting] = yield* SynchronizedRef.modifyEffect(lastSnapshot, (last) =>
              join(client).pipe(Effect.map((subscription) => [[subscription, last] as const, last] as const)),
            );

            const serverTime = yield* Clock.currentTimeMillis;
            yield* send({ type: 'hello', payload: { serverTime, bootId: info.bootId } });
            if (Option.isSome(greeting)) yield* sendOut(greeting.value);

            yield* PubSub.take(messages).pipe(
              Effect.flatMap((item) =>
                item === Flush
                  ? Deferred.succeed(client.flushed, undefined)
                  : Effect.andThen(
                      sendOut(item),
                      Ref.update(client.backlog, (waiting) => waiting - sizeOf(item)),
                    ),
              ),
              Effect.forever,
              Effect.forkScoped,
            );

            const missed = yield* Ref.make(0);
            // The ping is written apart: a write to a client that does not read waits for it, and the count must go on.
            const heartbeat = Effect.sleep(pingInterval).pipe(
              Effect.andThen(Ref.getAndUpdate(missed, Num.increment)),
              Effect.tap((unanswered) =>
                unanswered < MAX_MISSED ? Effect.forkScoped(send({ type: 'ping' })) : Effect.void,
              ),
              Effect.repeat({ until: (unanswered) => unanswered >= MAX_MISSED }),
              Effect.andThen(Metric.update(WsMetrics.heartbeatClosed, 1)),
              Effect.as(new Socket.CloseEvent(4000, 'heartbeat')),
            );
            const overLimit = Deferred.await(client.tooSlow).pipe(
              Effect.andThen(Metric.update(WsMetrics.slowClosed, 1)),
              Effect.as(new Socket.CloseEvent(4001, 'too slow')),
            );

            const receive = (text: string) =>
              decodeClient(text).pipe(
                Effect.flatMap((message) => (message.type === 'ping' ? send({ type: 'pong' }) : Ref.set(missed, 0))),
                Effect.ignore,
              );
            // Until the client closes (`pull` then fails) or is to be closed. The close frame waits behind what the
            // socket still holds, so its answer may never come: the client is forgotten at once, its queue with it.
            const closing = yield* pull.pipe(
              Effect.flatMap((frames) => Effect.forEach(frames, receive, { discard: true })),
              Effect.forever,
              Effect.raceFirst(heartbeat),
              Effect.raceFirst(overLimit),
            );
            yield* write(closing);
          },
          Effect.scoped,
          Effect.catchTag('SocketError', () => Effect.void),
        );

        return {
          // Encoded once for every client, and only when one is connected: a message that does not encode is logged
          // once and neither sent nor kept.
          publish: Effect.fn(function* (message) {
            yield* Metric.update(WsMetrics.published, message.type);
            const connected = (yield* Ref.get(clients)).size > 0;
            const text = connected ? yield* encodeOrLog(message) : Option.none<string>();
            if (connected && Option.isNone(text)) return;
            const out: Outgoing = { message, text: Option.getOrNull(text) };
            yield* SynchronizedRef.updateEffect(
              lastSnapshot,
              Effect.fnUntraced(function* (last) {
                const connectedNow = yield* Ref.get(clients);
                yield* Effect.forEach(connectedNow, (client) => enqueued(client, sizeOf(out)), { discard: true });
                yield* PubSub.publish(pubsub, out);
                return message.type === 'snapshot' ? Option.some(out) : last;
              }),
            );
          }),
          size: Ref.get(clients).pipe(Effect.map((set) => set.size)),
          attach,
        };
      }),
    );

  /** The hub, pinging each client every 15 s. */
  static readonly layer: Layer.Layer<WsHub, never, AppInfo | Shutdown> = WsHub.layerWith({
    pingInterval: '15 seconds',
  });

  /** `GET /ws`, behind the guard: the upgrade, then one fiber per client. Any request without an upgrade is a 426. */
  static readonly route = HttpRouter.add(
    '*',
    '/ws',
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (Str.toLowerCase(request.headers.upgrade ?? '') !== 'websocket')
        return HttpServerResponse.text('WebSocket upgrade expected', {
          status: 426,
          contentType: 'text/plain;charset=utf-8',
        });
      const hub = yield* WsHub;
      const socket = yield* request.upgrade.pipe(Effect.orDie);
      yield* hub.attach(socket);
      return HttpServerResponse.empty();
    }),
  ).pipe(Layer.provide(Guarded));
}
