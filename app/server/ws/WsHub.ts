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
  Queue,
  Ref,
  Schema,
  Semaphore,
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

/** The last snapshot published: its text, or null when no client was connected to encode it for. */
interface Kept {
  readonly message: WsMessage;
  readonly text: string | null;
}

/** A connected client, as the hub sees it. */
interface Client {
  /** The texts to send it after its hello, in order: the snapshot kept, then what is published. */
  readonly queue: Queue.Queue<string | typeof Flush>;
  /** Completed once it took `Flush` (or left). */
  readonly flushed: Deferred.Deferred<void>;
  /** The characters queued for it and not written to its socket yet. */
  readonly backlog: Ref.Ref<number>;
  /** Completed when a message was published while its backlog was over the limit: it is then closed. */
  readonly tooSlow: Deferred.Deferred<void>;
}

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
        // A native set: Effect's `HashSet` compares structurally, and two clients that just joined are equal there.
        const clients = yield* Ref.make<ReadonlySet<Client>>(new Set());
        // The last snapshot published, sent to a client right after its hello: the monitor ticks every second or
        // more, and a page would wait that long for its first values. Published and kept in one step under its lock,
        // and read in the step that counts a client in: the client gets it then every message published after it,
        // none twice and none missed.
        const lastSnapshot = yield* SynchronizedRef.make<Option.Option<Kept>>(Option.none());

        yield* shutdown.before(
          Effect.gen(function* () {
            const waiting = yield* Ref.get(clients);
            yield* Effect.forEach(waiting, (client) => Queue.offer(client.queue, Flush), { discard: true });
            // A finalizer runs uninterruptibly: the wait is made interruptible for the timeout to end it.
            yield* Effect.forEach(waiting, (client) => Deferred.await(client.flushed), {
              concurrency: 'unbounded',
              discard: true,
            }).pipe(Effect.interruptible, Effect.timeout(FLUSH_TIMEOUT), Effect.ignore);
          }).pipe(Effect.withSpan('WsHub.flush')),
        );

        /** Counts a client out: nothing more is queued for it, and a flush no longer waits for it. */
        const leave = (client: Client) =>
          Ref.updateAndGet(clients, (set) => {
            const rest = new Set(set);
            rest.delete(client);
            return rest;
          }).pipe(
            Effect.flatMap((set) => Metric.update(WsMetrics.clients, set.size)),
            Effect.andThen(Deferred.succeed(client.flushed, undefined)),
          );

        /** Counts a client in for the life of the scope: what is published from then on is queued for it. */
        const join = (client: Client) =>
          Effect.acquireRelease(
            Ref.updateAndGet(clients, (set) => new Set(set).add(client)).pipe(
              Effect.flatMap((set) => Metric.update(WsMetrics.clients, set.size)),
            ),
            () => leave(client),
          );

        /**
         * Queues the text of a message for a client. One already over the limit leaves in this same step: it gets
         * neither this message nor a later one, which would hide from it that this one is missing.
         */
        const enqueue = Effect.fnUntraced(function* (client: Client, text: string) {
          const waiting = yield* Ref.getAndUpdate(client.backlog, (size) => size + text.length);
          if (waiting <= maxBacklog) return yield* Queue.offer(client.queue, text);
          yield* leave(client);
          return yield* Deferred.succeed(client.tooSlow, undefined);
        });

        /**
         * Counts a client in and queues the last snapshot for it, in one step under the lock of `publish`. A snapshot
         * published while no client was connected is encoded here, for the next ones too; one that does not encode is
         * logged and kept no longer.
         */
        const admit = (client: Client) =>
          SynchronizedRef.updateEffect(
            lastSnapshot,
            Effect.fnUntraced(function* (last) {
              yield* join(client);
              if (Option.isNone(last)) return last;
              const { message, text: known } = last.value;
              const text = known === null ? yield* encodeOrLog(message) : Option.some(known);
              if (Option.isNone(text)) return Option.none();
              yield* enqueue(client, text.value);
              return Option.some({ message, text: text.value });
            }),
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
            const client: Client = {
              queue: yield* Queue.unbounded<string | typeof Flush>(),
              flushed: yield* Deferred.make<void>(),
              backlog: yield* Ref.make(0),
              tooSlow: yield* Deferred.make<void>(),
            };
            yield* admit(client);

            const greet = Effect.gen(function* () {
              const serverTime = yield* Clock.currentTimeMillis;
              yield* send({ type: 'hello', payload: { serverTime, bootId: info.bootId } });
            });
            const forward = Queue.take(client.queue).pipe(
              Effect.flatMap((item) =>
                item === Flush
                  ? Deferred.succeed(client.flushed, undefined)
                  : Effect.andThen(
                      sendText(item),
                      Ref.update(client.backlog, (waiting) => waiting - item.length),
                    ),
              ),
              Effect.forever,
            );

            const missed = yield* Ref.make(0);
            // The ping is written apart: a write to a client that does not read waits for it, and the count must go on.
            // One at a time: a client that sends pongs without reading would have one more waiting at each tick.
            const pinging = yield* Semaphore.make(1);
            const ping = Semaphore.withPermitsIfAvailable(pinging, 1, send({ type: 'ping' }));
            const heartbeat = Effect.sleep(pingInterval).pipe(
              Effect.andThen(Ref.getAndUpdate(missed, Num.increment)),
              Effect.tap((unanswered) => (unanswered < MAX_MISSED ? Effect.forkScoped(ping) : Effect.void)),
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
            const listen = pull.pipe(
              Effect.flatMap((frames) => Effect.forEach(frames, receive, { discard: true })),
              Effect.forever,
            );
            // Until the client closes (`pull` then fails) or is to be closed, whatever write waits meanwhile, its
            // hello included. The close frame waits behind what the socket still holds, so its answer may never
            // come: the client is forgotten at once, its queue with it.
            const closing = yield* greet.pipe(
              Effect.andThen(Effect.forkScoped(forward)),
              Effect.andThen(listen),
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
            // Uninterruptible: a publisher interrupted midway would leave some clients without the message.
            yield* SynchronizedRef.updateEffect(
              lastSnapshot,
              Effect.fnUntraced(function* (last) {
                const keep = (text: string | null) =>
                  message.type === 'snapshot' ? Option.some({ message, text }) : last;
                const connected = yield* Ref.get(clients);
                if (connected.size === 0) return keep(null);
                const text = yield* encodeOrLog(message);
                if (Option.isNone(text)) return last;
                yield* Effect.forEach(connected, (client) => enqueue(client, text.value), { discard: true });
                return keep(text.value);
              }, Effect.uninterruptible),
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
