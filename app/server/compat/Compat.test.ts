import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { type CompatCheck, PARAM_FLAGS, type Profile } from '@llama-webui/shared';
import { Array as Arr, Deferred, Effect, Fiber, FileSystem, Layer, Path, Record as Rec, String as Str } from 'effect';
import { parseBenchHelp } from 'llamacpp-js/bench';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { commandOf } from '../supervisor/command.ts';
import { httpStub } from '../testing/llama.ts';
import { BENCH_FLAGS, SERVER_FLAGS, serverChecks } from './Compat.ts';

type Handler = Parameters<typeof httpStub>[0];

const awake = { asleep: false, chat: true };

const json =
  (body: string, status = 200): Handler =>
  (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(body);
  };
const text =
  (body: string, status = 200): Handler =>
  (_req, res) => {
    res.writeHead(status, { 'content-type': 'text/plain' }).end(body);
  };
/** A streamed chat reply of these chunks (JSON), ended by `[DONE]`. */
const sse =
  (chunks: ReadonlyArray<string>): Handler =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of chunks) res.write(`data: ${chunk}\n\n`);
    res.end('data: [DONE]\n\n');
  };

const TIMINGS = '"timings":{"prompt_n":1,"prompt_per_second":100,"predicted_n":4,"predicted_per_second":50}';
const PROPS =
  '{"build_info":"b4242-abc1234","model_path":"/models/m.gguf","total_slots":1,' +
  '"default_generation_settings":{"n_ctx":4096}}';
/** One slot, as `/slots` answers it. */
const slot = (processing: boolean) => `[{"id":0,"n_ctx":4096,"is_processing":${processing}}]`;
/** A chunk of a reply with text in `field`. */
const delta = (field: string, value: string) => `{"choices":[{"delta":{"${field}":"${value}"}}]}`;
/** The last chunk of a reply: no text, the reason it ended, and `extra` (its timings). */
const last = (extra = '') => `{"choices":[{"delta":{},"finish_reason":"length"}]${extra === '' ? '' : `,${extra}`}}`;

/** A llama-server that gives everything llama-webui asks of it. */
const GOOD: Readonly<Record<string, Handler>> = {
  '/health': json('{"status":"ok"}'),
  '/metrics': text('llamacpp:prompt_tokens_total 12\nllamacpp:requests_processing 0\n'),
  '/props': json(PROPS),
  '/slots': json(slot(false)),
  '/v1/chat/completions': sse([delta('content', 'Hi'), delta('content', ' there'), last(TIMINGS)]),
};

/** A stub llama-server answering `routes` over `GOOD`, and the paths it was asked, in order. */
const llama = Effect.fnUntraced(function* (routes: Readonly<Record<string, Handler>> = {}) {
  const asked: Array<string> = [];
  // A Map: a path is looked up among the routes only, never among the properties every object has.
  const all = new Map(Rec.toEntries({ ...GOOD, ...routes }));
  const stub = yield* httpStub((req, res) => {
    const path = req.url ?? '';
    asked.push(path);
    const handler = all.get(path);
    if (typeof handler === 'function') handler(req, res);
    else res.writeHead(404).end();
  });
  return { url: stub.url, asked };
});

/** The checks as `id → [status, detail]`. */
const outcome = (checks: ReadonlyArray<CompatCheck>) =>
  Rec.fromEntries(Arr.map(checks, (check) => [check.id, [check.status, check.detail]] as const));

/** The outcome of the checks of the llama-server at `url`, awake. */
const checked = (url: string) => Effect.map(serverChecks(url, awake), outcome);

layer(Layer.merge(LlamaHttp.layer, ServerLock.layer), { excludeTestServices: true })('Compat.serverChecks', (it) => {
  it.effect('every check passes on a llama-server that gives what llama-webui reads (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama();
      const checks = yield* serverChecks(server.url, awake);
      assert.deepStrictEqual(outcome(checks), {
        'server.health': ['pass', null],
        'server.metrics': ['pass', '2 metrics'],
        'server.props': ['pass', 'b4242-abc1234'],
        'server.props.fields': ['pass', '4 fields'],
        'server.slots': ['pass', '1 slot'],
        'server.chat': ['pass', '2 chunks'],
        'server.chat.timings': ['pass', '4 tokens'],
      });
      assert.deepStrictEqual(
        Arr.map(checks, (check) => check.group),
        Arr.makeBy(7, () => 'server' as const),
      );
    }),
  );

  it.effect('a llama-server that does not answer /health is asked nothing else (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/health': json('{"error":{"message":"Loading model"}}', 503) });
      const checks = yield* serverChecks(server.url, awake);
      assert.deepStrictEqual(checks[0]?.status, 'fail');
      assert.deepStrictEqual(checks[0]?.detail, 'HTTP 503');
      assert.deepStrictEqual(
        Arr.map(Arr.drop(checks, 1), (check) => [check.status, check.detail]),
        Arr.makeBy(6, () => ['skipped', 'llama-server does not answer /health']),
      );
      assert.deepStrictEqual(server.asked, ['/health']);
    }),
  );

  it.effect('a sleeping llama-server is asked /health and /metrics only, which do not wake it (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama();
      const checks = yield* serverChecks(server.url, { asleep: true, chat: true });
      assert.deepStrictEqual(
        Arr.map(checks, (check) => check.status),
        ['pass', 'pass', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped'],
      );
      assert.strictEqual(checks[2]?.detail, 'llama-server sleeps: the check would wake it');
      assert.deepStrictEqual(server.asked, ['/health', '/metrics']);
    }),
  );

  it.effect('sleep reported by /props stops the check before /slots and chat', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/props': json('{"is_sleeping":true}') });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(server.asked, ['/health', '/metrics', '/props']);
      for (const id of ['server.slots', 'server.chat', 'server.chat.timings'])
        assert.deepStrictEqual(got[id], ['skipped', 'llama-server sleeps: the check would wake it']);
    }),
  );

  it.effect('a malformed slot fails the whole list and cannot be treated as idle', () =>
    Effect.gen(function* () {
      for (const body of [
        '[]',
        '[{}]',
        '[{"n_ctx":4096,"is_processing":false}]',
        '[{"id":0,"n_ctx":4096,"is_processing":"false"}]',
        '[{"id":0,"is_processing":false}]',
        '[{"id":0,"n_ctx":4096,"is_processing":true},{"id":1,"n_ctx":4096,"busy":true}]',
      ]) {
        const server = yield* llama({ '/slots': json(body) });
        const got = yield* checked(server.url);
        assert.strictEqual(got['server.slots']?.[0], 'fail', body);
        assert.strictEqual(got['server.chat']?.[0], 'skipped', body);
        assert.isFalse(Arr.contains(server.asked, '/v1/chat/completions'));
      }
    }),
  );

  it.effect('a quality run starting during /slots prevents the optional chat', () =>
    Effect.gen(function* () {
      const lock = yield* ServerLock;
      const pending = yield* Deferred.make<() => void>();
      const server = yield* llama({
        '/slots': (req, res) => {
          Deferred.doneUnsafe(
            pending,
            Effect.succeed(() => json(slot(false))(req, res)),
          );
        },
      });
      const checking = yield* Effect.forkChild(checked(server.url));
      const respond = yield* Deferred.await(pending);
      yield* lock.takeForQuality;
      respond();
      const got = yield* Fiber.join(checking).pipe(Effect.ensuring(lock.releaseQuality));
      assert.deepStrictEqual(got['server.chat'], ['skipped', 'a quality benchmark is running']);
      assert.isFalse(Arr.contains(server.asked, '/v1/chat/completions'));
    }),
  );

  it.effect('a busy speed benchmark also prevents the optional chat', () =>
    Effect.gen(function* () {
      const lock = yield* ServerLock;
      const server = yield* llama();
      yield* lock.registerBench(Effect.succeed(true));
      const got = yield* checked(server.url).pipe(Effect.ensuring(lock.registerBench(Effect.succeed(false))));
      assert.deepStrictEqual(got['server.chat'], ['skipped', 'a benchmark is running']);
      assert.deepStrictEqual(got['server.chat.timings'], got['server.chat']);
      assert.isFalse(Arr.contains(server.asked, '/v1/chat/completions'));
    }),
  );

  it.effect('a benchmark cannot acquire the server until the chat stream ends', () =>
    Effect.gen(function* () {
      const lock = yield* ServerLock;
      const pending = yield* Deferred.make<() => void>();
      const server = yield* llama({
        '/v1/chat/completions': (req, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${delta('content', 'Hi')}\n\n`);
          Deferred.doneUnsafe(
            pending,
            Effect.succeed(() => res.end('data: [DONE]\n\n')),
          );
        },
      });
      const checking = yield* Effect.forkChild(checked(server.url));
      const finish = yield* Deferred.await(pending);
      const claim = yield* Effect.forkChild(lock.forBench(Effect.void), { startImmediately: true });
      const early = claim.pollUnsafe();
      finish();
      const got = yield* Fiber.join(checking);
      yield* Fiber.join(claim);
      assert.isUndefined(early);
      assert.deepStrictEqual(got['server.chat'], ['pass', '1 chunk']);
    }),
  );

  it.effect('an endpoint llama-server was started without is named with its flag (#219)', () =>
    Effect.gen(function* () {
      const off = json('{"error":{"code":501,"message":"not supported"}}', 501);
      const server = yield* llama({ '/metrics': off, '/slots': off });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.metrics'], ['fail', 'HTTP 501 (llama-server runs without --metrics)']);
      assert.deepStrictEqual(got['server.slots'], ['fail', 'HTTP 501 (llama-server runs without --slots)']);
      // The slots are not known busy: the reply is still asked.
      assert.deepStrictEqual(got['server.chat'], ['pass', '2 chunks']);
    }),
  );

  it.effect('metrics that are not llama.cpp metrics fail the check (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/metrics': text('process_cpu_seconds_total 3\n') });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.metrics'], ['fail', 'no llamacpp: metric in the reply']);
    }),
  );

  it.effect('a /props without a field llama-webui reads names it (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({
        // `total_slots` of another type is as good as absent.
        '/props': json(
          '{"build_info":"b1","model_path":"/m.gguf","total_slots":"one","default_generation_settings":{}}',
        ),
      });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.props'], ['pass', 'b1']);
      assert.deepStrictEqual(got['server.props.fields'], [
        'fail',
        'missing: total_slots, default_generation_settings.n_ctx',
      ]);
    }),
  );

  it.effect('a /props that is not JSON fails, and its fields are skipped (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/props': text('<html>') });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.props'], ['fail', 'a reply that is not JSON']);
      assert.deepStrictEqual(got['server.props.fields'], ['skipped', '/props is not read']);
    }),
  );

  it.effect('unless asked, no reply is asked: it would replace the cached context of a slot (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama();
      const checks = yield* serverChecks(server.url, { asleep: false, chat: false });
      const got = outcome(checks);
      const unasked = 'not asked: it replaces the cached context of a slot';
      assert.deepStrictEqual(got['server.slots'], ['pass', '1 slot']);
      assert.deepStrictEqual(got['server.chat'], ['skipped', unasked]);
      assert.deepStrictEqual(got['server.chat.timings'], ['skipped', unasked]);
      assert.deepStrictEqual(server.asked, ['/health', '/metrics', '/props', '/slots']);
    }),
  );

  it.effect('with every slot busy, no reply is asked: it would wait for a slot (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/slots': json(slot(true)) });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.slots'], ['pass', '1 slot']);
      const waits = 'every slot is busy: the reply would wait for one';
      assert.deepStrictEqual(got['server.chat'], ['skipped', waits]);
      assert.deepStrictEqual(got['server.chat.timings'], ['skipped', waits]);
      assert.isFalse(Arr.contains(server.asked, '/v1/chat/completions'));
    }),
  );

  it.effect('a chat reply llama-server refuses fails with its message, and skips the timings (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({
        '/v1/chat/completions': json('{"error":{"code":500,"message":"no chat template","type":"server_error"}}', 500),
      });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.chat'], ['fail', 'llama-server: no chat template']);
      assert.deepStrictEqual(got['server.chat.timings'], ['skipped', 'no chat reply']);
    }),
  );

  it.effect('a reply of reasoning only streams; one without timings fails that check alone (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({
        '/v1/chat/completions': sse([delta('reasoning_content', 'Hmm'), last()]),
      });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.chat'], ['pass', '1 chunk']);
      assert.deepStrictEqual(got['server.chat.timings'], ['fail', 'no timings in the reply']);
    }),
  );

  it.effect('a reply without any text fails (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama({
        '/v1/chat/completions': sse([last(TIMINGS)]),
      });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.chat'], ['fail', 'the reply has no text']);
      assert.deepStrictEqual(got['server.chat.timings'], ['pass', '4 tokens']);
    }),
  );
});

const TESTDATA = '../../../testdata';

const fixture = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.join(import.meta.dirname, TESTDATA, name));
});

layer(NodeServices.layer)('Compat flags', (it) => {
  it.effect('the flags checked of llama-server are the ones a command passes (#219)', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const profile: Profile = {
        id: 1,
        name: 'p',
        model: 'm.gguf',
        mmproj: 'mm.gguf',
        draft: 'd.gguf',
        specType: 'draft-simple',
        args: [],
        env: {},
        source: 'ui',
        createdAt: 0,
        updatedAt: 0,
      };
      const command = commandOf({
        profile,
        settings: { binary: 'llama-server', host: '127.0.0.1', port: 9090, env: {} },
        home: '/home/x',
        cwd: '/srv',
        p2pInEnvironment: false,
        path,
      });
      // Past `setpriv … --` and the binary: every flag of a command that sets everything a profile can.
      const own = Arr.drop(
        Arr.dropWhile(command.argv, (arg) => arg !== '--'),
        2,
      );
      const passed = Arr.filter(own, Str.startsWith('-'));
      assert.deepStrictEqual(Arr.sort(passed, Str.Order), Arr.sort(SERVER_FLAGS, Str.Order));
    }),
  );

  it.effect('the llama-bench its help fixture was taken from has every flag checked (#219)', () =>
    Effect.gen(function* () {
      const help = yield* fixture('llama-bench/help.txt');
      const listed = new Set(parseBenchHelp(help));
      const missing = Arr.filter([...BENCH_FLAGS, ...PARAM_FLAGS], (flag) => !listed.has(flag));
      assert.deepStrictEqual(missing, []);
    }),
  );
});
