import { HfUnreachable } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Schema, String as Str } from 'effect';
import { HttpClientRequest } from 'effect/http';
import { reasonOf } from './HfClient.ts';
import { HfHttp } from './HfHttp.ts';
import { hubHeaders } from './token.ts';

/** How many redirects a request follows (the Hub's `resolve` answers one, to the CDN): the next one fails it. */
const MAX_REDIRECTS = 6;

/** The Hub sent one redirect more than are followed: asking again would give the same. */
export class TooManyRedirects extends Schema.TaggedError<
  TooManyRedirects,
  { readonly TooManyRedirects: unique symbol }
>()('TooManyRedirects', { message: Schema.String }) {}

/** The URL of the file `path` of `repo` (`datasets/<id>` for a dataset) at `revision`, each segment of the path encoded. */
export const resolveUrl = (options: {
  readonly endpoint: string;
  readonly repo: string;
  readonly revision: string;
  readonly path: string;
}): string =>
  `${options.endpoint}/${options.repo}/resolve/${options.revision}/${Arr.join(Arr.map(Str.split(options.path, '/'), encodeURIComponent), '/')}`;

const unreachable = (reason: string): HfUnreachable =>
  HfUnreachable.make({ message: `Hugging Face unreachable: ${reason}` });

/**
 * The answer to a GET of `url` (`resolveUrl`) through `HfHttp`, whatever its status, its redirects followed by hand: the
 * token goes to the origin of `endpoint` only, never to the CDN that serves the file. The body belongs to the scope of
 * the caller, which bounds its wait and reads the status.
 */
export const getFile = Effect.fnUntraced(function* (options: {
  readonly url: string;
  readonly endpoint: string;
  readonly token: string | null;
  /** The `Range` header; the whole file without one. */
  readonly range?: string | undefined;
}) {
  const http = yield* HfHttp;
  const origin = Option.map(Option.fromNullishOr(URL.parse(options.endpoint)), (url) => url.origin);
  const range: Record<string, string> = options.range === undefined ? {} : { range: options.range };
  let url = options.url;
  for (let hops = 0; ; hops++) {
    const onEndpoint = Option.exists(origin, (o) => URL.parse(url)?.origin === o);
    const headers = { ...hubHeaders(onEndpoint ? options.token : null), ...range };
    const response = yield* http
      .execute(HttpClientRequest.get(url, { headers }))
      .pipe(Effect.mapError((error) => error.pipe(reasonOf, unreachable)));
    const location = response.headers.location;
    if (response.status < 300 || response.status >= 400 || location === undefined) return response;
    if (hops === MAX_REDIRECTS) {
      return yield* TooManyRedirects.make({ message: 'Too many redirects from Hugging Face' });
    }
    const next = URL.parse(location, url);
    if (next === null) return yield* unreachable(`invalid redirect to ${location}`);
    url = next.href;
  }
});
