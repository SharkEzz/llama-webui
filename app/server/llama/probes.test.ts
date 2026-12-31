import { assert, layer } from '@effect/vitest';
import { Array as Arr, Clock, Effect, Option } from 'effect';
import { freePort, httpStub, until } from '../testing/llama.ts';
import { LlamaHttp } from './LlamaHttp.ts';
import { health, locate, props, readLlama } from './probes.ts';

/** A stub that answers every request with `status` and `body`. */
const answering = (status: number, body: string, type = 'application/json') =>
  httpStub((_req, res) => {
    res.writeHead(status, { 'content-type': type }).end(body);
  });

/** One busy slot, as llama-server's `/slots` answers it (`testdata/fake/slots-busy.json`). */
const SLOTS =
  '[{"id":0,"n_ctx":40192,"is_processing":true,"id_task":2,"n_prompt_tokens":92,"n_prompt_tokens_processed":68,' +
  '"next_token":[{"has_next_token":true,"n_remain":279,"n_decoded":21}]}]';
const METRICS = Arr.join(
  [
    '# HELP llamacpp:tokens_predicted_total Number of generation tokens processed',
    '# TYPE llamacpp:tokens_predicted_total counter',
    'llamacpp:tokens_predicted_total 300',
    'llamacpp:requests_processing 1',
    '',
  ],
  '\n',
);

layer(LlamaHttp.layer, { excludeTestServices: true })('probes', (it) => {
  it.effect('health is the status, none when nothing listens or nothing answers within 800 ms', () =>
    Effect.gen(function* () {
      const ok = yield* answering(200, '{"status":"ok"}');
      const loading = yield* answering(503, '{"error":{"type":"unavailable_error"}}');
      const closed = yield* freePort;
      const silent = yield* httpStub(() => {});
      const statuses = yield* Effect.forEach([ok.port, loading.port, closed], (port) =>
        health({ port, https: false, prefix: '' }),
      );
      assert.deepStrictEqual(statuses, [Option.some(200), Option.some(503), Option.none()]);
      const start = yield* Clock.currentTimeMillis;
      const none = yield* health({ port: silent.port, https: false, prefix: '' });
      const end = yield* Clock.currentTimeMillis;
      const waited = end - start;
      assert.deepStrictEqual(none, Option.none());
      assert.isAtLeast(waited, 750);
      assert.isBelow(waited, 1500);
      yield* until(() => silent.closes() === 1);
    }),
  );

  it.effect('health reaches loopback for a wildcard host', () =>
    Effect.gen(function* () {
      const ok = yield* answering(200, '{"status":"ok"}');
      // `undefined`: no host at all.
      const statuses = yield* Effect.forEach(['0.0.0.0', '', undefined, null], (host) =>
        health(
          host === undefined
            ? { port: ok.port, https: false, prefix: '' }
            : { host, port: ok.port, https: false, prefix: '' },
        ),
      );
      assert.deepStrictEqual(statuses, Arr.replicate(Option.some(200), 4));
    }),
  );

  it.effect(
    'locate tells a llama-server: {"status":"ok"} and an unavailable_error are one, a web page and a JSON array are not (#28)',
    () =>
      Effect.gen(function* () {
        const ready = yield* answering(200, '{"status":"ok"}');
        const loading = yield* answering(
          503,
          '{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}',
        );
        const page = yield* answering(200, '<!doctype html><title>Hi</title>', 'text/html');
        const array = yield* answering(200, '[{"status":"ok"}]');
        const closed = yield* freePort;
        const answers = yield* Effect.forEach([ready.port, loading.port, page.port, array.port, closed], (port) =>
          Effect.map(
            locate({ port }),
            Option.map((found) => found.isLlama),
          ),
        );
        assert.deepStrictEqual(answers, [
          Option.some(true),
          Option.some(true),
          Option.some(false),
          Option.some(false),
          Option.none(),
        ]);
        // One request each: a server that answers once is found.
        assert.deepStrictEqual([ready.requests(), page.requests()], [1, 1]);
      }),
  );

  it.effect(
    'props: the JSON as it is; an error status, a body that is not JSON and no answer are PropsUnavailable with their message (#37)',
    () =>
      Effect.gen(function* () {
        const good = yield* answering(200, '{"total_slots":2,"model_path":"/m.gguf"}');
        const failing = yield* answering(500, 'boom', 'text/plain');
        const text = yield* answering(200, 'not json', 'text/plain');
        const refusing = yield* answering(401, '{"error":{"code":401,"message":"Invalid API Key"}}');
        const port = yield* freePort;
        const json = yield* props(good.url);
        assert.deepStrictEqual(json, { total_slots: 2, model_path: '/m.gguf' });
        const refusals = yield* Effect.forEach(
          [failing.url, refusing.url, text.url, `http://127.0.0.1:${port}`],
          (url) =>
            props(url).pipe(
              Effect.flip,
              Effect.map((error) => [error._tag, error.message]),
            ),
        );
        assert.deepStrictEqual(refusals, [
          ['PropsUnavailable', 'llama-server /props: HTTP 500'],
          ['PropsUnavailable', 'llama-server refuses the API key (HTTP 401): set the right one in Settings'],
          ['PropsUnavailable', 'llama-server /props: the reply is not JSON'],
          ['PropsUnavailable', 'llama-server is not responding on /props'],
        ]);
      }),
  );

  it.effect('readLlama reads health, slots and metrics of a loaded server', () =>
    Effect.gen(function* () {
      const server = yield* httpStub((req, res) => {
        if (req.url === '/health') res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
        else if (req.url === '/slots') res.writeHead(200, { 'content-type': 'application/json' }).end(SLOTS);
        else if (req.url === '/metrics') res.writeHead(200, { 'content-type': 'text/plain' }).end(METRICS);
        else res.writeHead(404).end();
      });
      const before = yield* Clock.currentTimeMillis;
      const raw = yield* readLlama({ host: '0.0.0.0', port: server.port, https: false, prefix: '' });
      assert.strictEqual(raw.health, 'ok');
      assert.isAtLeast(raw.at, before);
      assert.deepStrictEqual(raw.slots, [
        {
          id: 0,
          nCtx: 40192,
          processing: true,
          idTask: 2,
          nPromptTokens: 92,
          nPromptProcessed: 68,
          nDecoded: 21,
          nRemain: 279,
        },
      ]);
      assert.strictEqual(raw.metrics?.get('llamacpp:tokens_predicted_total'), 300);
      assert.strictEqual(server.requests(), 3);
    }),
  );

  it.effect('readLlama reads /slots only when its caller says so of the metrics just read', () =>
    Effect.gen(function* () {
      const paths: Array<string> = [];
      const server = yield* httpStub((req, res) => {
        paths.push(req.url ?? '');
        if (req.url === '/health') res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
        else if (req.url === '/slots') res.writeHead(200, { 'content-type': 'application/json' }).end(SLOTS);
        else if (req.url === '/metrics') res.writeHead(200, { 'content-type': 'text/plain' }).end(METRICS);
        else res.writeHead(404).end();
      });
      const seen: Array<number | undefined> = [];
      const left = yield* readLlama(
        { port: server.port, https: false, prefix: '' },
        {
          slots: (metrics) => {
            seen.push(metrics?.get('llamacpp:requests_processing'));
            return false;
          },
        },
      );
      assert.strictEqual(left.health, 'ok');
      assert.isNull(left.slots);
      assert.strictEqual(left.metrics?.get('llamacpp:tokens_predicted_total'), 300);
      assert.deepStrictEqual(paths, ['/health', '/metrics']);
      const read = yield* readLlama({ port: server.port, https: false, prefix: '' }, { slots: () => true });
      assert.lengthOf(read.slots ?? [], 1);
      assert.deepStrictEqual(paths, ['/health', '/metrics', '/health', '/metrics', '/slots']);
      // The decision is made on the metrics of this read.
      assert.deepStrictEqual(seen, [1]);
    }),
  );

  it.effect('readLlama stops at a loading server', () =>
    Effect.gen(function* () {
      const loading = yield* answering(503, '{"error":{"type":"unavailable_error"}}');
      const raw = yield* readLlama({ port: loading.port, https: false, prefix: '' });
      assert.deepStrictEqual([raw.health, raw.slots, raw.metrics], ['loading', null, null]);
      assert.strictEqual(loading.requests(), 1);
      const failing = yield* answering(500, 'boom', 'text/plain');
      const error = yield* readLlama({ port: failing.port, https: false, prefix: '' });
      assert.deepStrictEqual([error.health, error.slots, error.metrics], ['error', null, null]);
    }),
  );

  it.effect('a llama-server that never answers gives health down within a second', () =>
    Effect.gen(function* () {
      const silent = yield* httpStub(() => {});
      const start = yield* Clock.currentTimeMillis;
      const raw = yield* readLlama({ port: silent.port, https: false, prefix: '' });
      const waited = (yield* Clock.currentTimeMillis) - start;
      assert.deepStrictEqual([raw.health, raw.slots, raw.metrics], ['down', null, null]);
      assert.isAtLeast(waited, 750);
      assert.isBelow(waited, 1000);
      // Health answered, then /metrics silent: a caller that reads no slots without metrics waits 800 ms once.
      const halfSilent = yield* httpStub((req, res) => {
        if (req.url === '/health') res.writeHead(200).end('{"status":"ok"}');
      });
      const t0 = yield* Clock.currentTimeMillis;
      const partial = yield* readLlama(
        { port: halfSilent.port, https: false, prefix: '' },
        { slots: (metrics) => metrics !== null },
      );
      const took = (yield* Clock.currentTimeMillis) - t0;
      assert.deepStrictEqual([partial.health, partial.slots, partial.metrics], ['ok', null, null]);
      assert.isBelow(took, 1500);
      assert.strictEqual(halfSilent.requests(), 2);
      // Without a say, /slots is read after it, within its own 800 ms.
      const t1 = yield* Clock.currentTimeMillis;
      const both = yield* readLlama({ port: halfSilent.port, https: false, prefix: '' });
      const tookBoth = (yield* Clock.currentTimeMillis) - t1;
      assert.deepStrictEqual([both.health, both.slots, both.metrics], ['ok', null, null]);
      assert.isAtLeast(tookBoth, 1500);
      assert.isBelow(tookBoth, 2300);
    }),
  );

  it.effect('locate finds which of HTTP and HTTPS a port speaks, and nothing where nothing listens (#238)', () =>
    Effect.gen(function* () {
      const ok: Parameters<typeof httpStub>[0] = (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      };
      const plain = yield* httpStub(ok);
      const secure = yield* httpStub(ok, { https: true });
      const silent = yield* freePort;
      const found = yield* Effect.forEach([plain.port, secure.port, silent], (port) => locate({ port }));
      assert.deepStrictEqual(Arr.map(found, Option.getOrNull), [
        { target: { port: plain.port, https: false, prefix: '' }, isLlama: true },
        { target: { port: secure.port, https: true, prefix: '' }, isLlama: true },
        null,
      ]);
      // A port that answers in HTTP is never sent a TLS handshake.
      assert.strictEqual(plain.closes(), 1);
      const target = { port: secure.port, https: true, prefix: '' };
      const status = yield* health(target);
      assert.deepStrictEqual(status, Option.some(200));
      const raw = yield* readLlama(target);
      assert.strictEqual(raw.health, 'ok');
    }),
  );
});
