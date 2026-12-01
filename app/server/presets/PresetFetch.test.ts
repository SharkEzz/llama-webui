import { assert, describe, it } from '@effect/vitest';
import { ConfigProvider, type Duration, Effect, Layer, String as Str } from 'effect';
import { httpStub, later } from '../testing/llama.ts';
import { connectStub } from '../testing/proxy.ts';
import { PresetFetch } from './PresetFetch.ts';

/**
 * What `PresetFetch` gives for `url`, with the layer `layer`, on `env` as the whole environment: the fetched address
 * and text, or the failure's message.
 */
const fetched = (layer: Layer.Layer<PresetFetch>, url: string, env: Record<string, string> = {}) =>
  Layer.build(layer).pipe(
    Effect.flatMap((context) =>
      Effect.provideContext(
        Effect.gen(function* () {
          const presets = yield* PresetFetch;
          return yield* presets.fetch(url);
        }),
        context,
      ),
    ),
    Effect.map((reply): { url: string; source: string } | string => ({ url: reply.url, source: reply.source })),
    Effect.catchTag('PresetFetchFailed', (error) => Effect.succeed(error.message)),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    Effect.scoped,
  );

/** A `PresetFetch` that allows the links of `origin` (a stub's), with `timeout`. */
const on = (origin: string, timeout: Duration.Input = '2 seconds') =>
  PresetFetch.layerWith({ timeout, allowed: Str.startsWith(`${origin}/`) });

describe('PresetFetch', () => {
  it.live('a preset is read with its address, after its redirects (#176)', () =>
    Effect.gen(function* () {
      const seen: Array<Record<string, string | undefined>> = [];
      const stub = yield* httpStub((req, res) => {
        const { accept, cookie, authorization } = req.headers;
        seen.push({ accept, cookie, authorization });
        if (req.url === '/a') res.writeHead(302, { location: '/b' }).end();
        else res.writeHead(200, { 'content-type': 'text/plain' }).end('preset "A"\nub = 512\n');
      });
      const reply = yield* fetched(on(stub.url), `${stub.url}/a`);
      assert.deepStrictEqual(reply, { url: `${stub.url}/b`, source: 'preset "A"\nub = 512\n' });
      assert.strictEqual(seen.length, 2);
      for (const headers of seen) {
        assert.deepStrictEqual(headers, { accept: 'text/plain, */*', cookie: undefined, authorization: undefined });
      }
    }),
  );

  it.live('a fetch that cannot give a preset says why (#176)', () =>
    Effect.gen(function* () {
      const missing = yield* httpStub((_req, res) => {
        res.writeHead(404).end('no');
      });
      const reply1 = yield* fetched(on(missing.url), `${missing.url}/a`);
      assert.strictEqual(reply1, 'Could not fetch the preset: the server answered 404');

      const loop = yield* httpStub((_req, res) => {
        res.writeHead(302, { location: '/r' }).end();
      });
      const reply2 = yield* fetched(on(loop.url), `${loop.url}/r`);
      assert.strictEqual(reply2, 'Could not fetch the preset: more than 3 redirects');
      assert.strictEqual(loop.requests(), 4);

      const away = yield* httpStub((_req, res) => {
        res.writeHead(302, { location: 'https://example.com/a' }).end();
      });
      const reply3 = yield* fetched(on(away.url), `${away.url}/a`);
      assert.strictEqual(reply3, 'Could not fetch the preset: a redirect leads away from raw GitHub and gist links');
      assert.strictEqual(away.requests(), 1);

      let finished = false;
      const long = yield* httpStub((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        const chunk = Str.repeat(16 * 1024)('#');
        let sent = 0;
        const write = () => {
          if (res.destroyed) return;
          if (sent === 300 / 16) {
            finished = true;
            res.end();
            return;
          }
          sent++;
          res.write(chunk);
          later(10, write);
        };
        write();
      });
      const reply4 = yield* fetched(on(long.url), `${long.url}/a`);
      assert.strictEqual(reply4, 'Could not fetch the preset: it is longer than 256 KiB');
      assert.isFalse(finished);

      const nul = yield* httpStub((_req, res) => {
        res.end('preset "A"\u0000');
      });
      const binary = yield* httpStub((_req, res) => {
        res.end(Buffer.from([0xff, 0xfe, 0x41]));
      });
      for (const stub of [nul, binary]) {
        const reply5 = yield* fetched(on(stub.url), `${stub.url}/a`);
        assert.strictEqual(reply5, 'Could not fetch the preset: it is not a text file');
      }

      const silent = yield* httpStub(() => {});
      const reply6 = yield* fetched(on(silent.url, '300 millis'), `${silent.url}/a`);
      assert.strictEqual(reply6, 'Could not fetch the preset: no answer in 300 ms');
    }),
  );

  it.live('a fetch goes through the proxy of the environment, and offline it never leaves (#176)', () =>
    Effect.gen(function* () {
      const proxy = yield* connectStub;
      const url = 'https://raw.githubusercontent.com/o/r/main/a.preset';
      const proxied = yield* fetched(PresetFetch.layer, url, { HTTPS_PROXY: proxy.url });
      assert.match(
        typeof proxied === 'string' ? proxied : proxied.url,
        /^Could not fetch the preset: raw\.githubusercontent\.com is unreachable/,
      );
      assert.deepStrictEqual(proxy.connects(), ['raw.githubusercontent.com:443']);

      const offline = yield* fetched(PresetFetch.layer, url, {
        HTTPS_PROXY: proxy.url,
        LLAMA_WEBUI_TEST_OFFLINE: '1',
      });
      assert.strictEqual(
        offline,
        'Could not fetch the preset: raw.githubusercontent.com is unreachable (fetch failed)',
      );
      assert.deepStrictEqual(proxy.connects(), ['raw.githubusercontent.com:443']);
      assert.strictEqual(proxy.requests(), 0);
    }),
  );
});
