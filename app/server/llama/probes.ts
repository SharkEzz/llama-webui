import {
  healthOf,
  isLlamaHealthBody,
  type LlamaRaw,
  parsePrometheus,
  parseSlots,
  probeUrl,
  PropsUnavailable,
  ServerProps,
  type ServerState,
  stateHost,
} from '@llama-webui/shared';
import { Clock, Effect, Option, Schema } from 'effect';
import type { HttpClientResponse } from 'effect/http';
import { LlamaHttp } from './LlamaHttp.ts';

/** How long a probe of `/health` waits for its answer. */
const PROBE_TIMEOUT = '800 millis';
/** How long `/props` may take. */
const PROPS_TIMEOUT = '2 seconds';

/** An address where a llama-server may listen: `host` absent, empty or a wildcard means loopback. */
export interface Address {
  readonly host?: string | null;
  readonly port: number;
}

/** Where a llama-server listens, and whether it speaks HTTPS (it then speaks nothing else) or plain HTTP. */
export interface Target extends Address {
  readonly https: boolean;
  /** Its `--api-prefix`, before the path of every request; empty without one. */
  readonly prefix: string;
}

/** Where the llama-server of `state` answers; an external one on loopback. */
export const targetOf = (state: Extract<ServerState, { readonly port: number }>): Target => ({
  host: stateHost(state),
  port: state.port,
  https: state.https === true,
  // An external server says nothing of its prefix: under one, it is not seen at all.
  prefix: 'prefix' in state ? (state.prefix ?? '') : '',
});

/** The base URL of the llama-server at `target`. */
export const baseUrlOf = (target: Target): string =>
  probeUrl(target.host, target.port, { https: target.https, prefix: target.prefix });

const urlOf = (target: Target, path: string) => `${baseUrlOf(target)}${path}`;
const healthUrl = (target: Target) => urlOf(target, '/health');

/** The status `/health` answers (200 once loaded, 503 while loading), none when nothing answers within 800 ms. */
export const health = Effect.fn('probes.health')(function* (target: Target) {
  const client = yield* LlamaHttp;
  return yield* client.get(healthUrl(target)).pipe(
    Effect.map((res) => res.status),
    Effect.scoped,
    Effect.timeoutOption(PROBE_TIMEOUT),
    Effect.orElseSucceed(Option.none<number>),
  );
});

/** What answers `/health` at an address: how to reach it, and whether it is a llama-server. */
export interface Located {
  readonly target: Target;
  readonly isLlama: boolean;
}

/** What answers `/health` at `target`, whatever its status, within 800 ms. */
const locateAt = Effect.fnUntraced(function* (target: Target) {
  const client = yield* LlamaHttp;
  const res = yield* client
    .get(healthUrl(target))
    .pipe(Effect.timeoutOption(PROBE_TIMEOUT), Effect.orElseSucceed(Option.none));
  if (Option.isNone(res)) return Option.none<Located>();
  const body = yield* res.value.json.pipe(
    Effect.timeoutOption(PROBE_TIMEOUT),
    Effect.orElseSucceed(Option.none<unknown>),
  );
  return Option.some<Located>({ target, isLlama: Option.exists(body, isLlamaHealthBody) });
}, Effect.scoped);

/**
 * What answers at `address`: asked in plain HTTP, then in HTTPS only when nothing answered (a llama-server started with
 * a certificate closes a plain connection at once). None when neither does. It is a llama-server when its `/health`
 * answers JSON, `{"status":"ok"}` once loaded or `{"error":{"type":"unavailable_error",…}}` while loading: any other
 * HTTP service (a web server, another API) is not one (#28).
 */
export const locate = Effect.fn('probes.locate')(function* (address: Address) {
  const plain = yield* locateAt({ ...address, https: false, prefix: '' });
  return Option.isSome(plain) ? plain : yield* locateAt({ ...address, https: true, prefix: '' });
});

/**
 * One monitoring read of llama-server: `/health` (200 `ok`, 503 `loading`, another status `error`, nothing within
 * 800 ms `down`), then, once it is `ok`, `/metrics`, then `/slots` when `slots` says so of the metrics just read (null
 * when they failed; always, without `slots`), each within 800 ms, null on any failure. The caller decides because
 * `GET /slots` is activity for llama-server: it puts off the sleep of `--sleep-idle-seconds`, and wakes a sleeping
 * server or waits for its model, whereas `/health` and `/metrics` do neither. `at` is the time of the read.
 */
export const readLlama = Effect.fn('probes.readLlama')(function* (
  target: Target,
  options?: { readonly slots?: (metrics: ReadonlyMap<string, number> | null) => boolean },
) {
  const client = yield* LlamaHttp;
  const at = yield* Clock.currentTimeMillis;
  const status = yield* health(target);
  if (Option.isNone(status)) return { at, health: 'down', slots: null, metrics: null } satisfies LlamaRaw;
  const state = healthOf(status.value);
  if (state !== 'ok') return { at, health: state, slots: null, metrics: null } satisfies LlamaRaw;
  const read = <A>(path: string, body: (res: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, unknown>) =>
    client.get(urlOf(target, path)).pipe(
      Effect.flatMap(body),
      Effect.scoped,
      Effect.timeoutOption(PROBE_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
  const metrics = yield* read('/metrics', (res) => Effect.map(res.text, parsePrometheus));
  const slots =
    options?.slots === undefined || options.slots(metrics)
      ? yield* read('/slots', (res) => Effect.map(res.json, parseSlots))
      : null;
  return { at, health: state, slots, metrics } satisfies LlamaRaw;
});

/** `/props` gave no JSON: nothing answered (`silent`), an error `status`, or a body that is not JSON (`body`). */
export class PropsFailed extends Schema.TaggedError<PropsFailed, { readonly PropsFailed: unique symbol }>()(
  'PropsFailed',
  {
    reason: Schema.Literals(['silent', 'status', 'body']),
    /** The status answered, when one was. */
    status: Schema.NullOr(Schema.Int),
  },
) {}

/** llama-server was started with an API key, and the request had none or another one. */
const refusesKey = (failure: PropsFailed): boolean => failure.status === 401 || failure.status === 403;

const silent = PropsFailed.make({ reason: 'silent', status: null });

/** llama-server's `/props` at `baseUrl`, its JSON as it is, within 2 s; `PropsFailed` says why there is none. */
export const readProps = Effect.fn('probes.readProps')(function* (baseUrl: string) {
  const client = yield* LlamaHttp;
  return yield* client.get(`${baseUrl}/props`).pipe(
    Effect.mapError(() => silent),
    Effect.flatMap((res) =>
      res.status < 200 || res.status >= 300
        ? Effect.fail(PropsFailed.make({ reason: 'status', status: res.status }))
        : res.json.pipe(Effect.mapError(() => PropsFailed.make({ reason: 'body', status: res.status }))),
    ),
    Effect.scoped,
    Effect.timeoutOrElse({ duration: PROPS_TIMEOUT, orElse: () => Effect.fail(silent) }),
  );
});

const unavailable = (failure: PropsFailed) =>
  PropsUnavailable.make({
    message:
      failure.reason === 'status'
        ? refusesKey(failure)
          ? `llama-server refuses the API key (HTTP ${failure.status}): set the right one in Settings`
          : `llama-server /props: HTTP ${failure.status}`
        : failure.reason === 'body'
          ? 'llama-server /props: the reply is not JSON'
          : 'llama-server is not responding on /props',
  });

/**
 * llama-server's `/props` at `baseUrl` as `ServerProps`, within 2 s. An error status, a body that is not JSON (#37), a
 * JSON that is not an object (#115) and no answer are each a `PropsUnavailable` with its own message.
 */
export const props = Effect.fn('probes.props')(function* (baseUrl: string) {
  const json = yield* readProps(baseUrl).pipe(Effect.mapError(unavailable));
  return yield* Schema.decodeUnknownEffect(ServerProps)(json).pipe(
    Effect.mapError(() => PropsUnavailable.make({ message: 'llama-server /props: the reply is not a JSON object' })),
  );
});
