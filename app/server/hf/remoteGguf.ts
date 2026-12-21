import { gguf } from '@huggingface/gguf';
import { HfGgufUnreadable, type HfFile, HfUnreachable } from '@llama-webui/shared';
import { Array as Arr, Effect, type FileSystem, Number as Num, Option, Predicate, Stream, String as Str } from 'effect';
import { type HttpClientError, HttpClientRequest, type HttpClientResponse } from 'effect/http';
import type { ParsedShard } from '../models/gguf.ts';
import { type HubError, hubError, reasonOf } from './HfClient.ts';
import { HfHttp } from './HfHttp.ts';
import { hfEndpoint, hfToken, hubHeaders } from './token.ts';

/** How many redirects a range request follows (the Hub's `resolve` answers one, to the CDN): the next one fails it. */
const MAX_REDIRECTS = 6;
/**
 * The most bytes one answer may carry: `@huggingface/gguf` asks for 2 MB at a time, so a bigger body is a server that
 * ignored the end of the range.
 */
const MAX_CHUNK = 4 * 1024 * 1024;
/** Parts read at the same time. */
const CONCURRENCY = 4;

/** One range of a file, as the Hub sent it: its bytes and its `content-range` (the file's size is at its end). */
interface Chunk {
  readonly bytes: ArrayBuffer;
  readonly contentRange: string | undefined;
}

/** The URL of `path` in `repo` at `revision`, each segment of the path encoded. */
export const resolveUrl = (options: {
  readonly endpoint: string;
  readonly repo: string;
  readonly revision: string;
  readonly path: string;
}): string =>
  `${options.endpoint}/${options.repo}/resolve/${options.revision}/${Arr.join(Arr.map(Str.split(options.path, '/'), encodeURIComponent), '/')}`;

/** The text of a failure of the parser (an `Error`'s message, else the value). */
const messageOf = (error: unknown): string =>
  Predicate.hasProperty(error, 'message') && Predicate.isString(error.message) ? error.message : String(error);

const unreachable = (error: HttpClientError.HttpClientError): HfUnreachable =>
  HfUnreachable.make({ message: `Hugging Face unreachable: ${reasonOf(error)}` });

const tooLong = (): HfUnreachable => HfUnreachable.make({ message: 'Hugging Face sent more than the range asked for' });

/**
 * The body of `response`, `MAX_CHUNK` bytes at most: refused on its `content-length`, else (a chunked answer has none)
 * as soon as it goes past, the rest left unread.
 */
const boundedBody = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  if (Number(response.headers['content-length'] ?? '0') > MAX_CHUNK) return yield* tooLong();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  yield* response.stream.pipe(
    Stream.mapError(unreachable),
    Stream.runForEach((chunk) => {
      size += chunk.byteLength;
      if (size > MAX_CHUNK) return Effect.fail(tooLong());
      chunks.push(chunk);
      return Effect.void;
    }),
  );
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body.buffer;
});

/**
 * The parts of a GGUF on the Hub as `@huggingface/gguf` parses them, and its parameter count, without downloading it:
 * the parser asks for the start of each part (2 MB at a time, more while the header goes on), and each of its requests
 * goes through `HfHttp` as a `Range` GET of `<endpoint>/<repo>/resolve/<revision>/<path>`, its redirects followed by
 * hand (6 at most; the token only to the endpoint's origin, never to the CDN). An answer must be a 206 (a 416 past the
 * end of a small file reads as no bytes): a 200 would be the whole file. A refusal of the Hub is its `HubError`, a
 * header that does not parse `HfGgufUnreadable`. The caller bounds the time it waits.
 */
export const readRemoteGguf = Effect.fn('remoteGguf.read')(function* (options: {
  readonly repo: string;
  readonly revision: string;
  readonly files: ReadonlyArray<HfFile>;
}): Effect.fn.Return<
  { readonly shards: ReadonlyArray<ParsedShard>; readonly parameterCount: number },
  HubError | HfGgufUnreadable,
  HfHttp | FileSystem.FileSystem
> {
  const http = yield* HfHttp;
  const { token } = yield* hfToken;
  const endpoint = yield* hfEndpoint;
  const origin = Option.map(Option.fromNullishOr(URL.parse(endpoint)), (url) => url.origin);
  const services = yield* Effect.context();

  /** The answer to `range` of the file at `start`, its redirects followed. */
  const chunk = (start: string, range: string): Effect.Effect<Chunk, HubError | HfGgufUnreadable> =>
    Effect.gen(function* () {
      let url = start;
      for (let hops = 0; ; hops++) {
        const onEndpoint = Option.exists(origin, (o) => URL.parse(url)?.origin === o);
        const headers = { ...hubHeaders(onEndpoint ? token : null), range };
        const response = yield* http
          .execute(HttpClientRequest.get(url, { headers }))
          .pipe(Effect.mapError(unreachable));
        const location = response.headers.location;
        if (response.status >= 300 && response.status < 400 && location !== undefined) {
          if (hops === MAX_REDIRECTS)
            return yield* HfUnreachable.make({ message: 'Too many redirects from Hugging Face' });
          const next = URL.parse(location, url);
          if (next === null) {
            return yield* HfUnreachable.make({ message: `Hugging Face unreachable: invalid redirect to ${location}` });
          }
          url = next.href;
          continue;
        }
        const contentRange = response.headers['content-range'];
        if (response.status === 416) return { bytes: new ArrayBuffer(0), contentRange };
        if (response.status === 200) {
          return yield* HfUnreachable.make({ message: 'Hugging Face sent the whole file instead of its header' });
        }
        if (response.status !== 206) return yield* hubError(response, { repo: options.repo, hasToken: token !== null });
        const bytes = yield* boundedBody(response);
        return { bytes, contentRange };
      }
    }).pipe(Effect.scoped);

  /** One part parsed: the parser's requests answered by `chunk`, the first refusal of the Hub kept as the error. */
  const part = Effect.fnUntraced(function* (file: HfFile) {
    let refusal: HubError | HfGgufUnreadable | null = null;
    const url = resolveUrl({ endpoint, repo: options.repo, revision: options.revision, path: file.path });
    /** The parser's own `fetch`: a range of the file, read through `HfHttp`. */
    const fetchRange = (_input: string | URL | Request, init?: RequestInit, signal?: AbortSignal) =>
      Effect.runPromiseWith(services)(
        chunk(url, new Headers(init?.headers).get('range') ?? 'bytes=0-').pipe(
          Effect.map(
            ({ bytes, contentRange }) =>
              new Response(bytes, {
                status: 206,
                headers: contentRange === undefined ? {} : { 'content-range': contentRange },
              }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              refusal ??= error;
            }),
          ),
        ),
        { signal },
      );
    return yield* Effect.tryPromise({
      try: (signal) =>
        gguf(url, { computeParametersCount: true, fetch: (input, init) => fetchRange(input, init, signal) }),
      catch: (error) =>
        refusal ?? HfGgufUnreadable.make({ message: `Unreadable GGUF ${file.path}: ${messageOf(error)}` }),
    });
  });

  const parts = yield* Effect.forEach(options.files, part, { concurrency: CONCURRENCY });
  return {
    shards: parts,
    parameterCount: Num.sumAll(Arr.map(parts, (p) => p.parameterCount)),
  };
});
