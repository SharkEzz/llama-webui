import { assert, describe, it } from '@effect/vitest';
import { Array as Arr, Effect, Ref, String as Str } from 'effect';
import { HttpClient, type HttpClientRequest, HttpClientResponse } from 'effect/http';
import { HfHttp } from './HfHttp.ts';
import { getFile, resolveUrl } from './resolveFile.ts';

const HUB = 'https://hub.test';
const FILE = `${HUB}/o/r/resolve/main/m.gguf`;

/** What `getFile` gives for `FILE`, and the requests it made, on a Hub that answers `reply`. */
const asked = Effect.fnUntraced(function* (reply: (url: string) => Response, range?: string) {
  const requests = yield* Ref.make<ReadonlyArray<HttpClientRequest.HttpClientRequest>>([]);
  const client = HttpClient.make((request) =>
    Ref.update(requests, Arr.append(request)).pipe(Effect.as(HttpClientResponse.fromWeb(request, reply(request.url)))),
  );
  const answer = yield* getFile({ url: FILE, endpoint: HUB, token: 'secret', range }).pipe(
    Effect.scoped,
    Effect.provideService(HfHttp, client.pipe(HttpClient.withScope)),
    Effect.result,
  );
  return { answer, requests: yield* Ref.get(requests) };
});

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('resolveFile', () => {
  it('encodes each segment of the path', () => {
    const url = resolveUrl({ endpoint: HUB, repo: 'datasets/o/r', revision: 'abc', path: 'Q8 0/m#1.gguf' });
    assert.strictEqual(url, `${HUB}/datasets/o/r/resolve/abc/Q8%200/m%231.gguf`);
  });

  it.effect('the token goes to the endpoint only, the range to every hop', () =>
    Effect.gen(function* () {
      const { answer, requests } = yield* asked((url) => {
        if (url === FILE) return redirect('/o/renamed/resolve/main/m.gguf');
        return Str.startsWith(HUB)(url) ? redirect('https://cdn.test/m') : new Response('body', { status: 206 });
      }, 'bytes=5-');
      assert.isTrue(answer._tag === 'Success' && answer.success.status === 206);
      assert.deepStrictEqual(
        Arr.map(requests, ({ url, headers }) => [url, headers.authorization, headers.range]),
        [
          [FILE, 'Bearer secret', 'bytes=5-'],
          [`${HUB}/o/renamed/resolve/main/m.gguf`, 'Bearer secret', 'bytes=5-'],
          ['https://cdn.test/m', undefined, 'bytes=5-'],
        ],
      );
    }),
  );

  it.effect('a refusal is an answer, left to the caller', () =>
    Effect.gen(function* () {
      const { answer } = yield* asked(() => new Response(null, { status: 404 }));
      assert.isTrue(answer._tag === 'Success' && answer.success.status === 404);
    }),
  );

  it.effect('the seventh redirect, and one that leads nowhere, are failures', () =>
    Effect.gen(function* () {
      const loop = yield* asked(() => redirect(FILE));
      assert.isTrue(loop.answer._tag === 'Failure' && loop.answer.failure._tag === 'TooManyRedirects');
      assert.strictEqual(loop.requests.length, 7);
      const lost = yield* asked(() => redirect('http://['));
      assert.isTrue(lost.answer._tag === 'Failure');
      if (lost.answer._tag === 'Failure') {
        assert.strictEqual(lost.answer.failure.message, 'Hugging Face unreachable: invalid redirect to http://[');
      }
    }),
  );
});
