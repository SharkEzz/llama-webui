import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { type CompatCheck, PARAM_FLAGS, type Profile } from '@llama-webui/shared';
import { Array as Arr, Effect, FileSystem, Path, Record as Rec, String as Str } from 'effect';
import { parseBenchHelp } from 'llamacpp-js/bench';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { commandOf } from '../supervisor/command.ts';
import { httpStub } from '../testing/llama.ts';
import { BENCH_FLAGS, SERVER_FLAGS, serverChecks } from './Compat.ts';

type Handler = Parameters<typeof httpStub>[0];

const awake = { asleep: false };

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
const PROPS =
  '{"build_info":"b4242-abc1234","model_path":"/models/m.gguf","total_slots":1,' +
  '"default_generation_settings":{"n_ctx":4096}}';
/** One idle slot, as `/slots` answers it. */
const SLOT = '[{"id":0,"n_ctx":4096,"is_processing":false}]';

/** A llama-server that gives everything llama-webui asks of it. */
const GOOD: Readonly<Record<string, Handler>> = {
  '/health': json('{"status":"ok"}'),
  '/metrics': text('llamacpp:prompt_tokens_total 12\nllamacpp:requests_processing 0\n'),
  '/props': json(PROPS),
  '/slots': json(SLOT),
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

layer(LlamaHttp.layer, { excludeTestServices: true })('Compat.serverChecks', (it) => {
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
      });
      assert.deepStrictEqual(
        Arr.map(checks, (check) => check.group),
        Arr.makeBy(5, () => 'server' as const),
      );
      // Nothing that takes a slot: no chat completion is asked.
      assert.deepStrictEqual(server.asked, ['/health', '/metrics', '/props', '/slots']);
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
        Arr.makeBy(4, () => ['skipped', 'llama-server does not answer /health']),
      );
      assert.deepStrictEqual(server.asked, ['/health']);
    }),
  );

  it.effect('a sleeping llama-server is asked /health and /metrics only, which do not wake it (#219)', () =>
    Effect.gen(function* () {
      const server = yield* llama();
      const checks = yield* serverChecks(server.url, { asleep: true });
      assert.deepStrictEqual(
        Arr.map(checks, (check) => check.status),
        ['pass', 'pass', 'skipped', 'skipped', 'skipped'],
      );
      assert.strictEqual(checks[2]?.detail, 'llama-server sleeps: the check would wake it');
      assert.deepStrictEqual(server.asked, ['/health', '/metrics']);
    }),
  );

  it.effect('sleep reported by /props stops the check before /slots', () =>
    Effect.gen(function* () {
      const server = yield* llama({ '/props': json('{"is_sleeping":true}') });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(server.asked, ['/health', '/metrics', '/props']);
      assert.deepStrictEqual(got['server.slots'], ['skipped', 'llama-server sleeps: the check would wake it']);
    }),
  );

  it.effect('a malformed slot fails the whole list', () =>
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
      }
    }),
  );

  it.effect('an endpoint llama-server was started without is named with its flag (#219)', () =>
    Effect.gen(function* () {
      const off = json('{"error":{"code":501,"message":"not supported"}}', 501);
      const server = yield* llama({ '/metrics': off, '/slots': off });
      const got = yield* checked(server.url);
      assert.deepStrictEqual(got['server.metrics'], ['fail', 'HTTP 501 (llama-server runs without --metrics)']);
      assert.deepStrictEqual(got['server.slots'], ['fail', 'HTTP 501 (llama-server runs without --slots)']);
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
