import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { type CompatCheck, CompatReport, LISTED_VALUES, PARAM_FLAGS } from '@llama-webui/shared';
import {
  Array as Arr,
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  pipe,
  Record as Rec,
  Schema,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { SqlClient } from 'effect/sql';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { ServerTest } from '../testing/http.ts';
import { fakeOutside, freePort, pidAlive } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { SERVER_FLAGS, withoutHome } from './Compat.ts';

/** The home of the test (`HOME`, and `~/bin` the whole `PATH`): nothing of the user's is found or run. */
class Home extends Context.Service<Home, string>()('@llama-webui/app/server/compat/http.test/Home') {}

const HomeLive = FileSystem.FileSystem.pipe(
  Effect.flatMap((fs) => fs.makeTempDirectoryScoped({ prefix: 'lw-compat-' })),
  Layer.effect(Home),
);

const homeConfig = ConfigProvider.layerAdd(
  Effect.map(Home, (home) => ConfigProvider.fromUnknown({ HOME: home, PATH: `${home}/bin` })),
  { asPrimary: true },
).pipe(Layer.provideMerge(HomeLive));

const served = serve(ApiRoutes).pipe(
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(homeConfig),
  Layer.provideMerge(NodeServices.layer),
);

/** An executable shell script at `file` running `body`. */
const writeScript = Effect.fnUntraced(function* (file: string, body: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`);
  yield* fs.chmod(file, 0o755);
});

const VALUES = Rec.fromEntries(LISTED_VALUES);

/**
 * A `--help` of llama-server that lists `flags`, each at column 0 with its help at column 40, as llama.cpp prints it, and
 * the values llama-webui knows for the flags that have some.
 */
const helpOf = (flags: ReadonlyArray<string>) => {
  const valuesIn = (flag: string) =>
    Option.match(Rec.get(VALUES, flag), {
      onNone: () => '',
      onSome: (values) => `, allowed values: ${Arr.join(values, ', ')}`,
    });
  const lines = Arr.map(flags, (flag) => `${Str.padEnd(40)(flag)}help of ${flag}${valuesIn(flag)}`);
  return Arr.join(['----- common params -----', '', ...lines, ''], '\n');
};

/** A llama-server at `~/bin/llama-server`: its `--version`, and a `--help` that lists `flags`. */
const writeServer = Effect.fnUntraced(function* (
  flags: ReadonlyArray<string>,
  build: number = 4242,
  commit: string = 'abc1234',
) {
  const home = yield* Home;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(`${home}/bin`, { recursive: true });
  yield* fs.writeFileString(`${home}/bin/server-help.txt`, helpOf(flags));
  yield* writeScript(
    `${home}/bin/llama-server`,
    Arr.join(
      [
        `if [ "$1" = "--version" ]; then echo "built with cc for x86_64 (build ${build}, commit ${commit})" >&2; exit 0; fi`,
        `if [ "$1" = "--help" ]; then cat "${home}/bin/server-help.txt"; fi`,
      ],
      '\n',
    ),
  );
  yield* fs.utimes(`${home}/bin/llama-server`, build, build);
});

/** A llama-bench at `~/bin/llama-bench`: one device, and the `--help` of a real llama-bench (`testdata/`). */
const writeBench = Effect.gen(function* () {
  const home = yield* Home;
  const path = yield* Path.Path;
  const help = path.join(import.meta.dirname, '../../../testdata/llama-bench/help.txt');
  yield* writeScript(
    `${home}/bin/llama-bench`,
    Arr.join(
      [
        'if [ "$1" = "--list-devices" ]; then',
        "  printf 'Available devices:\\n  CUDA0: NVIDIA GeForce RTX 5070 Ti (15933 MiB, 15643 MiB free)\\n'; exit 0; fi",
        `if [ "$1" = "--help" ]; then cat "${help}"; fi`,
      ],
      '\n',
    ),
  );
});

/** A run: `POST /api/compat/run`, without a body. */
const run = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const res = yield* client.execute(HttpClientRequest.post('/api/compat/run'));
  assert.strictEqual(res.status, 200);
  const json = yield* res.json;
  return yield* Schema.decodeUnknownEffect(CompatReport)(json);
});

const useBinary = Effect.fnUntraced(function* (binary: string) {
  const settings = yield* SettingsRepo;
  yield* settings.patch({ binary });
});

/** A profile saved with these arguments. */
const saveProfile = Effect.fnUntraced(function* (name: string, args: ReadonlyArray<string>) {
  const profiles = yield* ProfilesRepo;
  yield* profiles.create({ name, model: 'm.gguf', args, env: {} });
});

/** The checks as `id → status`. */
const statuses = (checks: ReadonlyArray<CompatCheck>) =>
  Rec.fromEntries(Arr.map(checks, (check) => [check.id, check.status] as const));
const detailOf = (report: CompatReport, id: string) =>
  Arr.findFirst(report.checks, (check) => check.id === id).pipe(
    Option.map((check) => check.detail),
    Option.getOrUndefined,
  );

const ALL_FLAGS = [...SERVER_FLAGS, ...PARAM_FLAGS, '-c', '--fit', '--load-mode', '--numa'];
const NO_SERVER = 'no llama-server is running';

layer(served, { excludeTestServices: true, buildPerTest: true })('POST /api/compat/run', (it) => {
  it.effect('without llama-server nor llama-bench, both are reported missing and the rest is skipped (#219)', () =>
    Effect.gen(function* () {
      const home = yield* Home;
      yield* useBinary(`${home}/bin/llama-server`);
      const report = yield* run;
      assert.deepInclude(report, { score: 0, passed: 0, failed: 2, skipped: 16, build: null, serverBuild: null });
      // The home directory is written `~`: the report is meant to be pasted in a public issue.
      assert.strictEqual(detailOf(report, 'binary.found'), 'not found: ~/bin/llama-server (the binary setting)');
      assert.strictEqual(detailOf(report, 'bench.found'), 'not found: ~/bin/llama-bench');
      assert.strictEqual(detailOf(report, 'binary.help'), 'llama-server is not found');
      assert.strictEqual(detailOf(report, 'bench.devices'), 'llama-bench is not found');
      assert.strictEqual(detailOf(report, 'server.health'), NO_SERVER);
    }),
  );

  it.effect('a llama.cpp build with every flag passes, the running server skipped when none runs (#219)', () =>
    Effect.gen(function* () {
      const home = yield* Home;
      const fs = yield* FileSystem.FileSystem;
      yield* writeServer(ALL_FLAGS);
      yield* writeBench;
      yield* useBinary('~/bin/llama-server');
      const report = yield* run;
      assert.deepInclude(report, { score: 100, passed: 11, failed: 0, skipped: 7, build: 'b4242 (abc1234)' });
      assert.strictEqual(report.version, 'dev');
      const real = yield* fs.realPath(`${home}/bin/llama-server`);
      assert.strictEqual(detailOf(report, 'binary.found'), withoutHome(home)(real));
      assert.isFalse(Arr.some(report.checks, (check) => Str.includes(home)(check.detail ?? '')));
      assert.strictEqual(detailOf(report, 'binary.version'), 'b4242 (abc1234)');
      assert.strictEqual(detailOf(report, 'binary.help'), `${ALL_FLAGS.length} flags`);
      assert.strictEqual(detailOf(report, 'binary.flags.managed'), `${SERVER_FLAGS.length} flags`);
      assert.strictEqual(detailOf(report, 'bench.found'), '~/bin/llama-bench');
      assert.strictEqual(detailOf(report, 'bench.devices'), '1 device');
      assert.strictEqual(detailOf(report, 'bench.flags.run'), '7 flags');
      assert.deepStrictEqual(
        Arr.map(
          Arr.filter(report.checks, (check) => check.group === 'server'),
          (check) => [check.status, check.detail],
        ),
        Arr.makeBy(6, () => ['skipped', NO_SERVER]),
      );
    }),
  );

  it.effect('running again after a rebuild checks the new flags at the same path', () =>
    Effect.gen(function* () {
      yield* useBinary('~/bin/llama-server');
      yield* writeServer(ALL_FLAGS, 11);
      const first = yield* run;
      assert.strictEqual(first.build, 'b11 (abc1234)');
      assert.strictEqual(statuses(first.checks)['binary.flags.managed'], 'pass');
      yield* writeServer(
        Arr.filter(ALL_FLAGS, (flag) => flag !== '--props'),
        12,
      );
      const second = yield* run;
      assert.strictEqual(second.build, 'b12 (abc1234)');
      assert.strictEqual(detailOf(second, 'binary.flags.managed'), 'missing: --props');
    }),
  );

  it.effect('only the server needs the extra flags emitted by Tuning', () =>
    Effect.gen(function* () {
      yield* writeServer([...SERVER_FLAGS, ...PARAM_FLAGS]);
      yield* writeBench;
      yield* useBinary('~/bin/llama-server');
      const report = yield* run;
      assert.strictEqual(detailOf(report, 'binary.flags.params'), 'missing: -c, --fit, --load-mode, --numa');
      assert.strictEqual(statuses(report.checks)['bench.flags.params'], 'pass');
    }),
  );

  it.effect('an explicit empty device list passes and unrecognized output fails', () =>
    Effect.gen(function* () {
      const home = yield* Home;
      const bench = `${home}/bin/llama-bench`;
      yield* useBinary('~/bin/llama-server');
      yield* writeScript(bench, "echo 'Available devices: (none)'");
      const empty = yield* run;
      assert.strictEqual(statuses(empty.checks)['bench.devices'], 'pass');
      assert.strictEqual(detailOf(empty, 'bench.devices'), '0 devices');
      yield* writeScript(bench, "echo 'Available devices: GPU 0 (16 GiB)'");
      const changed = yield* run;
      assert.strictEqual(statuses(changed.checks)['bench.devices'], 'fail');
    }),
  );

  it.effect('a llama-server without a flag llama-webui passes fails that check and lowers the score (#219)', () =>
    Effect.gen(function* () {
      yield* writeServer(Arr.filter(ALL_FLAGS, (flag) => flag !== '--props' && flag !== '-ncmoe'));
      yield* writeBench;
      yield* useBinary('~/bin/llama-server');
      const report = yield* run;
      assert.deepInclude(report, { score: 81, passed: 9, failed: 2, skipped: 7 });
      assert.strictEqual(detailOf(report, 'binary.flags.managed'), 'missing: --props');
      assert.strictEqual(detailOf(report, 'binary.flags.params'), 'missing: -ncmoe');
      assert.strictEqual(statuses(report.checks)['bench.flags.params'], 'pass');
    }),
  );

  it.effect('the profiles with a flag this build does not have fail one check, named with their flags (#225)', () =>
    Effect.gen(function* () {
      yield* writeServer(ALL_FLAGS);
      yield* writeBench;
      yield* useBinary('~/bin/llama-server');
      const none = yield* run;
      assert.strictEqual(statuses(none.checks)['binary.flags.profiles'], 'skipped');
      assert.strictEqual(detailOf(none, 'binary.flags.profiles'), 'there is no profile');
      yield* saveProfile('Qwen chat', ['-c', '8192', '-ngl', '99']);
      yield* saveProfile('Plain', []);
      const known = yield* run;
      assert.strictEqual(statuses(known.checks)['binary.flags.profiles'], 'pass');
      assert.strictEqual(detailOf(known, 'binary.flags.profiles'), '2 profiles');
      yield* saveProfile('Old draft', ['--draft-max', '16', '-c', '4096', '--draft-max', '8', '-bar']);
      yield* saveProfile('Vision', ['--foo', '1', '--ctx-size=4096']);
      const report = yield* run;
      assert.strictEqual(
        detailOf(report, 'binary.flags.profiles'),
        'unknown: Old draft (--draft-max, -bar); Vision (--foo, --ctx-size=)',
      );
      // One check, whatever the number of profiles.
      assert.deepInclude(report, { passed: known.passed - 1, failed: 1 });
    }),
  );

  it.effect('the values of this build llama-webui does not offer, and those it lost, fail one check (#264)', () =>
    Effect.gen(function* () {
      const home = yield* Home;
      const fs = yield* FileSystem.FileSystem;
      const file = `${home}/bin/server-help.txt`;
      yield* writeServer(ALL_FLAGS);
      yield* useBinary('~/bin/llama-server');
      const known = yield* run;
      assert.strictEqual(detailOf(known, 'binary.flags.values'), '4 flags');
      const help = yield* fs.readFileString(file);
      yield* writeServer(ALL_FLAGS, 4243);
      yield* fs.writeFileString(
        file,
        pipe(
          help,
          Str.replaceAll('q5_0, q5_1', 'q5_0, q5_1, q3_0'),
          Str.replace('none, layer, row, tensor', 'none, layer, tensor'),
        ),
      );
      const changed = yield* run;
      assert.strictEqual(
        detailOf(changed, 'binary.flags.values'),
        'not offered by llama-webui: -ctk q3_0; -ctv q3_0; missing: -sm row',
      );
      // A build that does not list its values is not compared.
      yield* writeServer(ALL_FLAGS, 4244);
      yield* fs.writeFileString(file, Str.replaceAll(/, allowed values: .*/g, '')(help));
      const report = yield* run;
      assert.strictEqual(statuses(report.checks)['binary.flags.values'], 'skipped');
    }),
  );

  it.effect('a reserved flag of an old profile is left out, as in the profile editor (#225)', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* writeServer(Arr.filter(ALL_FLAGS, (flag) => flag !== '--props'));
      yield* useBinary('~/bin/llama-server');
      yield* saveProfile('Old', []);
      yield* sql`UPDATE profiles SET args_json = ${'["--props", "--host=0.0.0.0"]'}`;
      const report = yield* run;
      assert.strictEqual(detailOf(report, 'binary.flags.managed'), 'missing: --props');
      assert.strictEqual(statuses(report.checks)['binary.flags.profiles'], 'pass');
    }),
  );

  it.effect('a flag llama-webui passes that the help lists as removed is missing (#225)', () =>
    Effect.gen(function* () {
      const home = yield* Home;
      const fs = yield* FileSystem.FileSystem;
      yield* writeServer(ALL_FLAGS);
      const help = yield* fs.readFileString(`${home}/bin/server-help.txt`);
      yield* fs.writeFileString(
        `${home}/bin/server-help.txt`,
        Str.replace('help of --props', 'the argument has been removed. use --other')(help),
      );
      yield* useBinary('~/bin/llama-server');
      const report = yield* run;
      assert.strictEqual(detailOf(report, 'binary.flags.managed'), 'missing: --props');
    }),
  );

  it.effect('a llama-server whose --help lists nothing fails it and skips its flags (#219)', () =>
    Effect.gen(function* () {
      yield* writeServer([]);
      yield* useBinary('~/bin/llama-server');
      const got = statuses((yield* run).checks);
      assert.deepInclude(got, {
        'binary.found': 'pass',
        'binary.version': 'pass',
        'binary.help': 'fail',
        'binary.flags.managed': 'skipped',
        'binary.flags.params': 'skipped',
        'binary.flags.values': 'skipped',
        'binary.flags.profiles': 'skipped',
      });
    }),
  );

  it.effect('an external llama-server is checked as it runs, its build against the binary setting (#219)', () =>
    Effect.gen(function* () {
      // The build of the fake's /props (`testdata/fake/props.json`).
      yield* writeServer(ALL_FLAGS, 13468, '87a9305f0');
      yield* writeBench;
      yield* useBinary('~/bin/llama-server');
      const port = yield* freePort;
      const pid = yield* Effect.scoped(
        Effect.gen(function* () {
          const outside = yield* fakeOutside({ port });
          const supervisor = yield* Supervisor;
          yield* saveProfile('Chat', ['-c', '8192']);
          const detected = yield* supervisor.detectExternal(port);
          assert.isTrue(detected);
          const report = yield* run;
          assert.deepStrictEqual(
            Arr.filter(report.checks, (check) => check.status !== 'pass'),
            [],
          );
          assert.deepInclude(report, { score: 100, passed: 18, failed: 0, skipped: 0 });
          assert.deepInclude(report, { build: 'b13468 (87a9305f0)', serverBuild: 'b13468-87a9305f0' });
          // llama.cpp rebuilt at the setting's path while the old build still runs.
          yield* writeServer(ALL_FLAGS, 13500, 'fedcba987');
          const rebuilt = yield* run;
          assert.deepInclude(rebuilt, { passed: 17, failed: 1, build: 'b13500 (fedcba987)' });
          assert.strictEqual(
            detailOf(rebuilt, 'server.build'),
            'b13468-87a9305f0 runs, the binary setting is b13500 (fedcba987)',
          );
          return outside.pid;
        }),
      );
      assert.isFalse(pidAlive(pid));
    }),
  );

  it.effect('a running llama-server with an API key is asked with the key of the settings (#236)', () =>
    Effect.gen(function* () {
      const supervisor = yield* Supervisor;
      const settings = yield* SettingsRepo;
      const port = yield* freePort;
      yield* fakeOutside({ port, env: { LLAMA_API_KEY: 'k-outside', FAKE_SLOTS_IDLE: '1' } });
      const detected = yield* supervisor.detectExternal(port);
      assert.isTrue(detected);
      const refused = yield* run;
      assert.strictEqual(detailOf(refused, 'server.props'), 'HTTP 401');
      yield* settings.patch({ apiKey: 'k-outside' });
      const read = statuses((yield* run).checks);
      assert.deepStrictEqual(
        [read['server.health'], read['server.metrics'], read['server.props'], read['server.slots']],
        ['pass', 'pass', 'pass', 'pass'],
      );
    }),
  );

  it.effect('a running llama-server with a self-signed certificate passes the checks (#238)', () =>
    Effect.gen(function* () {
      const supervisor = yield* Supervisor;
      const port = yield* freePort;
      yield* fakeOutside({ port, https: true, env: { FAKE_SLOTS_IDLE: '1' } });
      const detected = yield* supervisor.detectExternal(port);
      assert.isTrue(detected);
      const read = statuses((yield* run).checks);
      assert.deepStrictEqual(
        [read['server.health'], read['server.metrics'], read['server.props'], read['server.slots']],
        ['pass', 'pass', 'pass', 'pass'],
      );
    }),
  );
});
