import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient';
import { isPresetUrl, PresetFetchFailed, type PresetFetched } from '@llama-webui/shared';
import { Context, Duration, Effect, Layer, Option, type Scope, Stream, String as Str } from 'effect';
import { HttpClient, type HttpClientError, HttpClientRequest, type HttpClientResponse } from 'effect/http';
import { isTestOffline, offlineClient, proxyEnv } from '../http/proxyEnv.ts';

/** How many redirects a fetch follows. */
const MAX_REDIRECTS = 3;
/** The most bytes a preset file may have: above the 65 536 characters of a source, so that the review judges it. */
const MAX_BYTES = 256 * 1024;

const isRedirect = (status: number): boolean =>
  status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

const failed = (why: string) => PresetFetchFailed.make({ message: `Could not fetch the preset: ${why}` });

/** `10 s`, `300 ms`: the timeout as its message says it. */
const said = (timeout: Duration.Duration): string => {
  const ms = Duration.toMillis(timeout);
  return ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
};

/** `<host> is unreachable (<cause>)`, from the error of the request to `url`. */
const unreachable = (url: string, error: HttpClientError.HttpClientError) => {
  const reason = error.reason;
  const cause =
    'description' in reason && reason.description !== undefined
      ? reason.description
      : reason.cause instanceof Error
        ? reason.cause.message
        : reason._tag;
  return failed(`${URL.parse(url)?.hostname ?? url} is unreachable (${cause})`);
};

/** The UTF-8 text of `bytes`, or nothing when they are not text (an invalid sequence, a NUL). */
const textOf = (bytes: Uint8Array): Option.Option<string> => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return Str.includes('\u0000')(text) ? Option.none() : Option.some(text);
  } catch {
    return Option.none();
  }
};

/**
 * The fetch of a preset file by its link, for review: a GET with `Accept: text/plain, *\/*` and nothing of the app's
 * (no cookie, no token), on agents of its own through the proxy of the environment (loopback and `NO_PROXY` direct);
 * 3 redirects at most, each to an allowed link; the body read up to 256 KiB, as UTF-8 text without a NUL; all within
 * the timeout (10 s). With `LLAMA_WEBUI_TEST_OFFLINE=1` (exact value) nothing leaves the machine.
 */
export class PresetFetch extends Context.Service<
  PresetFetch,
  { readonly fetch: (url: string) => Effect.Effect<PresetFetched, PresetFetchFailed> }
>()('@llama-webui/app/server/presets/PresetFetch') {
  /** Tests: a shorter timeout, and the links allowed (a stub on 127.0.0.1). */
  static readonly layerWith = (options: {
    readonly timeout: Duration.Input;
    readonly allowed: (url: string) => boolean;
  }): Layer.Layer<PresetFetch> =>
    Layer.unwrap(
      Effect.gen(function* () {
        const service = Layer.effect(PresetFetch, PresetFetch.make(options));
        if (yield* isTestOffline) return Layer.provide(service, Layer.succeed(HttpClient.HttpClient, offlineClient));
        const agents = { keepAlive: false, proxyEnv: yield* proxyEnv };
        return Layer.provide(service, NodeHttpClient.layerNodeHttpOptions(agents));
      }).pipe(Effect.orDie),
    );

  /** The service on the client of the context: each request belongs to the scope of its fetch. */
  private static readonly make = Effect.fnUntraced(function* (options: {
    readonly timeout: Duration.Input;
    readonly allowed: (url: string) => boolean;
  }) {
    const timeout = Duration.fromInputUnsafe(options.timeout);
    const base = yield* HttpClient.HttpClient;
    const client = HttpClient.withScope(base);

    /** The response to `url`, its redirects followed. */
    const follow = (
      url: string,
      hops: number,
    ): Effect.Effect<readonly [string, HttpClientResponse.HttpClientResponse], PresetFetchFailed, Scope.Scope> =>
      Effect.flatMap(
        client
          .execute(HttpClientRequest.get(url, { headers: { accept: 'text/plain, */*' } }))
          .pipe(Effect.mapError((error) => unreachable(url, error))),
        (response) => {
          if (!isRedirect(response.status)) return Effect.succeed([url, response] as const);
          if (hops === MAX_REDIRECTS) return Effect.fail(failed(`more than ${MAX_REDIRECTS} redirects`));
          const next = URL.parse(response.headers.location ?? '', url)?.href;
          return next !== undefined && options.allowed(next)
            ? follow(next, hops + 1)
            : Effect.fail(failed('a redirect leads away from raw GitHub and gist links'));
        },
      );

    const fetch = (url: string): Effect.Effect<PresetFetched, PresetFetchFailed> =>
      Effect.gen(function* () {
        const [read, response] = yield* follow(url, 0);
        if (response.status < 200 || response.status >= 300) {
          return yield* failed(`the server answered ${response.status}`);
        }
        const chunks = yield* Stream.runFoldEffect(
          response.stream,
          () => ({ size: 0, parts: [] as Array<Uint8Array> }),
          (acc, chunk) =>
            acc.size + chunk.length > MAX_BYTES
              ? Effect.fail(failed('it is longer than 256 KiB'))
              : Effect.succeed({ size: acc.size + chunk.length, parts: [...acc.parts, chunk] }),
        ).pipe(Effect.mapError((error) => (error._tag === 'PresetFetchFailed' ? error : unreachable(read, error))));
        const bytes = new Uint8Array(chunks.size);
        let at = 0;
        for (const part of chunks.parts) {
          bytes.set(part, at);
          at += part.length;
        }
        const source = yield* Effect.fromOption(textOf(bytes)).pipe(
          Effect.mapError(() => failed('it is not a text file')),
        );
        return { url: read, source };
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(failed(`no answer in ${said(timeout)}`)),
        }),
      );

    return PresetFetch.of({ fetch });
  });

  static readonly layer: Layer.Layer<PresetFetch> = PresetFetch.layerWith({
    timeout: '10 seconds',
    allowed: isPresetUrl,
  });
}
