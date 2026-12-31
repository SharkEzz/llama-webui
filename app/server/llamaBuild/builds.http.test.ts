import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import {
  type CmakeValues,
  DEFAULT_SETTINGS,
  LLAMA_BUILD_STEPS,
  LlamaBuild,
  type LlamaBuildRequest,
  LlamaBuildRun,
  LlamaBuildRunView,
  LlamaImportedOptions,
  LlamaOptions,
  type Profile,
  Settings,
  type WsMessage,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Config,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { membersOf } from '../process/session.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { ServerTest } from '../testing/http.ts';
import { FAKE_CMAKE, freePort, pidAlive } from '../testing/llama.ts';
import { Folder, FolderLive, RepoLive, sh } from '../testing/llamaOrigin.ts';
import { ServicesTest } from '../testing/services.ts';
import { WsHub } from '../ws/WsHub.ts';
import { LlamaBuilder } from './LlamaBuilder.ts';

/** The machine of a build: `<folder>/tools` first in the `PATH`, with the fake CMake and compilers. */
const Machine = ConfigProvider.layerAdd(
  Effect.gen(function* () {
    const folder = yield* Folder;
    const path = yield* Config.String('PATH');
    return ConfigProvider.fromUnknown({ PATH: `${folder}/tools:${path}` });
  }),
  { asPrimary: true },
);

/** What the builder published on `/ws`. */
class Published extends Context.Service<Published, Ref.Ref<ReadonlyArray<WsMessage>>>()(
  '@llama-webui/app/server/llamaBuild/builds.http.test/Published',
) {}

const RecordingHub = Layer.effect(
  WsHub,
  Effect.gen(function* () {
    const published = yield* Published;
    return WsHub.of({
      publish: (message) => Ref.update(published, Arr.append(message)),
      size: Effect.succeed(0),
      attach: () => Effect.void,
    });
  }),
);

const BuilderAlone = LlamaBuilder.layerWith({ killTimeout: '200 millis', liveEvery: '10 millis' });
const BuilderLive = BuilderAlone.pipe(
  Layer.provide(RecordingHub),
  Layer.provideMerge(Layer.effect(Published, Ref.make<ReadonlyArray<WsMessage>>([]))),
  Layer.provideMerge(RepoLive),
);

const served = serve(ApiRoutes).pipe(
  Layer.provideMerge(BuilderLive),
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(Machine),
  Layer.provideMerge(FolderLive),
  Layer.provideMerge(NodeServices.layer),
);

/** A llama.cpp of two versions, each with its `version.txt`, and the programs a build needs. */
const prepare = Effect.gen(function* () {
  yield* sh(`
git init -q -b master origin
git -C origin config uploadpack.allowFilter true
for n in 1 2; do
  echo "v$n" > origin/version.txt
  git -C origin add version.txt
  GIT_COMMITTER_DATE="179800000$n +0000" git -C origin commit -q -m "server : version $n"
  git -C origin tag "b$n"
done
mkdir tools
ln -s '${FAKE_CMAKE}' tools/cmake
for name in cc c++ ninja; do printf '#!/bin/sh\\necho 9.9.9\\n' > "tools/$name"; chmod +x "tools/$name"; done`);
  const cloned = yield* send('POST', '/clone');
  assert.strictEqual(cloned.status, 200);
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const send = Effect.fnUntraced(function* (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(`/api/llama-build${path}`);
  const encoded = yield* encodeJson(body ?? null);
  const res = yield* client.execute(
    body === undefined ? base : HttpClientRequest.bodyText(base, encoded, 'application/json'),
  );
  const json = res.status === 204 ? null : yield* res.json;
  return { status: res.status, json };
});

/** `path` answered with `status`, its body decoded. */
const read = <S extends Schema.Constraint>(schema: S, expected = 200) => {
  const decode = Schema.decodeUnknownEffect(schema);
  return Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
    const reply = yield* send(method, path, body);
    assert.strictEqual(reply.status, expected);
    return yield* decode(reply.json);
  });
};

const view = read(LlamaBuildRunView)('GET', '/run');
const builds = read(Schema.Array(LlamaBuild))('GET', '/builds');
const start = (values: CmakeValues = {}, to: string | null = null) => {
  const request: LlamaBuildRequest = { to, values, jobs: 2 };
  return read(LlamaBuildRun, 202)('POST', '/run', request);
};

/** The run once `done` says so of it. */
const runWhen = Effect.fnUntraced(function* (done: (run: LlamaBuildRun) => boolean) {
  for (;;) {
    const { run, lines } = yield* view;
    if (run !== null && done(run)) return { run, lines: Arr.map(lines, ({ text }) => text) };
    yield* Effect.sleep('10 millis');
  }
});
const ended = runWhen((run) => run.status !== 'running');
const build = Effect.fnUntraced(function* (values?: CmakeValues, to?: string | null) {
  yield* start(values, to);
  return yield* ended;
});

/** The pid of the compiler of a build that hangs, once it runs. */
const compiler = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = `${yield* Folder}/llama.cpp/build/compiler.pid`;
  for (;;) {
    const pid = yield* Effect.option(fs.readFileString(file));
    if (Option.exists(pid, (text) => /^\d+\n$/.test(text))) return Number(Option.getOrThrow(pid));
    yield* Effect.sleep('10 millis');
  }
});

layer(served, { excludeTestServices: true, buildPerTest: true })('/api/llama-build, the builds', (it) => {
  it.effect('a version is compiled, checked and listed, with the libraries it needs and no other file (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const started = yield* start({ GGML_CUDA: 'ON', CMAKE_CXX_FLAGS: '-O3 $(touch oops); x' }, 'b1');
      assert.deepInclude(started, { id: 1, status: 'running', step: 'source', jobs: 2, error: null });
      const { run, lines } = yield* ended;
      assert.deepInclude(run, { status: 'done', step: 'check', error: null, version: started.version });
      assert.include(
        lines,
        'values: GGML_CUDA=ON CMAKE_CXX_FLAGS=-O3 $(touch oops); x CMAKE_BUILD_RPATH_USE_ORIGIN=ON',
      );
      const [made] = yield* builds;
      assert.deepInclude(made, {
        id: run.buildId ?? '',
        active: false,
        running: false,
        error: null,
        values: started.values,
      });
      assert.match(made?.id ?? '', /^b1-\d{8}-\d{6}$/);
      const files = yield* sh(`cd 'llama.cpp/builds/${made?.id}' && find . | sort && readlink bin/libggml.so`);
      assert.deepStrictEqual(Str.split(files, '\n'), [
        '.',
        './bin',
        './bin/libggml-cuda.so',
        './bin/libggml.so',
        './bin/libggml.so.1',
        './bin/libggml.so.1.3.0',
        './bin/llama-bench',
        './bin/llama-fit-params',
        './bin/llama-server',
        './build.json',
        'libggml.so.1',
      ]);
      const version = yield* sh(`'${made?.binary}' --version`);
      assert.match(version, /build 1, commit [0-9a-f]{9}\) source v1$/);
    }),
  );

  it.effect('the build is used by the binary setting, and cannot be deleted then (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const first = yield* build({}, 'b1');
      const second = yield* build();
      assert.strictEqual(second.run.version.tag, 'b2');
      const id = first.run.buildId;
      const settings = yield* read(Settings)('POST', `/builds/${id}/use`);
      const listed = yield* builds;
      assert.deepStrictEqual(
        Arr.map(listed, (b) => [b.version.tag, b.active, b.binary === settings.binary]),
        [
          ['b2', false, false],
          ['b1', true, true],
        ],
      );
      const status = yield* send('GET', '');
      assert.deepInclude(status.json, { behind: 1 });
      const refused = yield* send('DELETE', `/builds/${id}`);
      assert.strictEqual(refused.status, 409);
      assert.deepInclude(refused.json, { _tag: 'LlamaBuildInUse' });
      const removed = yield* send('DELETE', `/builds/${second.run.buildId}`);
      assert.strictEqual(removed.status, 204);
      const left = yield* builds;
      assert.deepStrictEqual(
        Arr.map(left, (b) => b.id),
        [id],
      );
      for (const path of [`/builds/${second.run.buildId}/use`, '/builds/b9-20260101-000000/use']) {
        const unknown = yield* send('POST', path);
        assert.strictEqual(unknown.status, 404);
      }
      const outside = yield* send('DELETE', '/builds/..%2Frepo');
      assert.strictEqual(outside.status, 404);
    }),
  );

  it.effect('the build llama-server runs is told and cannot be deleted once another one is in use', () =>
    Effect.gen(function* () {
      yield* prepare;
      const first = yield* build({}, 'b1');
      const id = first.run.buildId ?? '';
      const { binary } = yield* read(Settings)('POST', `/builds/${id}/use`);
      const profile: Profile = {
        id: 1,
        name: 'p',
        model: 'm.gguf',
        args: [],
        env: {},
        port: yield* freePort,
        source: 'ui',
        createdAt: 0,
        updatedAt: 0,
      };
      const supervisor = yield* Supervisor;
      const command = yield* buildCommand({ profile, settings: { ...DEFAULT_SETTINGS, binary } });
      yield* supervisor.start(command);
      const state = yield* supervisor.state;
      const pid = state.kind === 'starting' ? state.pid : 0;
      assert.isTrue(pidAlive(pid));
      const second = yield* build();
      yield* send('POST', `/builds/${second.run.buildId}/use`);
      const listed = yield* builds;
      assert.deepStrictEqual(
        Arr.map(
          Arr.filter(listed, (b) => b.running),
          (b) => [b.id, b.active],
        ),
        [[id, false]],
      );
      const refused = yield* send('DELETE', `/builds/${id}`);
      assert.strictEqual(refused.status, 409);
      assert.deepInclude(refused.json, { _tag: 'LlamaBuildInUse', message: 'llama-server runs this build' });
      yield* supervisor.stop;
      assert.isFalse(pidAlive(pid));
      const removed = yield* send('DELETE', `/builds/${id}`);
      assert.strictEqual(removed.status, 204);
    }),
  );

  it.effect('during a switch, neither the build that is stopping nor the one being launched can be deleted', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* build({}, 'b1');
      yield* build();
      // Neither is the `binary` setting: only the server keeps them.
      const [next, old] = yield* builds;
      if (next === undefined || old === undefined) return assert.fail('two builds are expected');
      // One that takes its time to stop, until the supervisor kills it.
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(old.binary, "#!/bin/sh\ntrap '' TERM\nexec sleep 1000\n");
      const port = yield* freePort;
      const commandOf = (binary: string) =>
        buildCommand({
          profile: {
            id: 1,
            name: 'p',
            model: 'm.gguf',
            args: [],
            env: {},
            port,
            source: 'ui',
            createdAt: 0,
            updatedAt: 0,
          },
          settings: { ...DEFAULT_SETTINGS, binary },
        });
      const supervisor = yield* Supervisor;
      const first = yield* commandOf(old.binary);
      const second = yield* commandOf(next.binary);
      yield* supervisor.start(first);
      const switching = yield* Effect.forkChild(supervisor.switchTo(second));
      yield* supervisor.state.pipe(Effect.repeat({ until: (state) => state.kind === 'stopping' }));
      const listed = yield* builds;
      assert.deepStrictEqual(
        Arr.map(listed, (b) => [b.id, b.active, b.running]),
        [
          [next.id, false, true],
          [old.id, false, true],
        ],
      );
      for (const { id } of [old, next]) {
        const refused = yield* send('DELETE', `/builds/${id}`);
        assert.strictEqual(refused.status, 409);
      }
      yield* Fiber.join(switching);
      yield* supervisor.stop;
    }),
  );

  it.effect('a build whose devices cannot be listed is told and can be used: llama-server may hold the cards', () =>
    Effect.gen(function* () {
      yield* prepare;
      const { run, lines } = yield* build({ FAKE: 'unlisted' });
      const devicesError = 'llama-bench --list-devices killed by SIGSEGV';
      assert.deepInclude(run, { status: 'done', error: null, devicesError });
      assert.include(lines, `[llama-webui] the devices could not be listed: ${devicesError}`);
      // Kept with the build, whatever runs next.
      const good = yield* build({}, 'b1');
      assert.notProperty(good.run, 'devicesError');
      const listed = yield* builds;
      assert.deepStrictEqual(
        Arr.map(listed, (b) => [b.version.tag, b.error, b.devicesError]),
        [
          ['b1', null, undefined],
          ['b2', null, devicesError],
        ],
      );
      const used = yield* send('POST', `/builds/${run.buildId}/use`);
      assert.strictEqual(used.status, 200);
    }),
  );

  it.effect('a library an earlier build left in the build folder is not copied', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* build({ FAKE: 'broken' }, 'b1');
      yield* sh(`cd llama.cpp/build/bin
echo old > libggml.so.0.9.0
ln -s libggml.so.0.9.0 libggml.so.0
ln -s gone libggml.so.7`);
      const { run } = yield* build();
      const files = yield* sh(`cd 'llama.cpp/builds/${run.buildId}/bin' && ls libggml.so*`);
      assert.deepStrictEqual(Str.split(files, '\n'), ['libggml.so', 'libggml.so.1', 'libggml.so.1.3.0']);
    }),
  );

  it.effect('a copy cut short by a kill is deleted at the next start, a build is not', () =>
    Effect.gen(function* () {
      yield* prepare;
      const { run } = yield* build();
      yield* sh('mkdir -p llama.cpp/builds/.b1-20260101-000000/bin llama.cpp/builds/.mine');
      yield* BuilderAlone.pipe(Layer.fresh, Layer.build, Effect.scoped);
      const left = yield* sh('LC_ALL=C ls -A llama.cpp/builds');
      assert.deepStrictEqual(Str.split(left, '\n'), ['.mine', run.buildId]);
    }),
  );

  it.effect('a build that does not run is listed as failed and cannot be used (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const { run } = yield* build({ FAKE: 'broken' });
      const why = 'llama-server --version exited with code 127: libfoo.so.1: cannot open shared object file';
      assert.deepInclude(run, { status: 'failed', step: 'check', error: why });
      const [made] = yield* builds;
      assert.deepInclude(made, { id: run.buildId ?? '', error: why });
      const refused = yield* send('POST', `/builds/${run.buildId}/use`);
      assert.strictEqual(refused.status, 409);
      assert.deepInclude(refused.json, { _tag: 'LlamaBuildUnusable' });
    }),
  );

  it.effect('a step that fails says why and leaves no build; the next one starts over (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const refused = yield* build({ FAKE: 'refuse' });
      assert.deepInclude(refused.run, { status: 'failed', step: 'configure', error: 'No such backend', buildId: null });
      const failed = yield* build({ FAKE: 'fail' });
      const error = 'ggml.cpp:12:3: error: no member named x';
      assert.deepInclude(failed.run, { id: 2, status: 'failed', step: 'compile', error, buildId: null });
      assert.deepStrictEqual(failed.run.progress, { done: 2, total: 3 });
      const none = yield* builds;
      assert.deepStrictEqual(none, []);
      const { run } = yield* build();
      assert.deepInclude(run, { id: 3, status: 'done' });
    }),
  );

  it.effect('/ws gets each step, the progress and every line once, the end of the run last (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const { lines } = yield* build({ FAKE: 'slow' });
      const messages = yield* Effect.flatMap(Published, Ref.get);
      const runs = Arr.flatMap(messages, (m) => (m.type === 'llama-build-run' ? [m.payload] : []));
      const sent = Arr.flatMap(messages, (m) => (m.type === 'llama-build-log' ? m.payload.lines : []));
      assert.deepStrictEqual(Arr.dedupe(Arr.map(runs, ({ step }) => step)), [...LLAMA_BUILD_STEPS]);
      assert.isTrue(Arr.some(runs, ({ progress }) => progress?.done === 1 && progress.total === 3));
      assert.deepStrictEqual(
        Arr.map(sent, ({ text }) => text),
        lines,
      );
      assert.deepStrictEqual(
        Arr.map(sent, ({ seq }) => seq),
        Arr.makeBy(sent.length, (i) => i),
      );
      assert.deepStrictEqual(
        Arr.map(
          Arr.filter(runs, ({ status }) => status !== 'running'),
          ({ status }) => status,
        ),
        ['done'],
      );
      const last = messages.at(-1);
      assert.strictEqual(last?.type, 'llama-build-run');
    }),
  );

  it.effect('a build that does not run is deleted once a newer one is made (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* build({ FAKE: 'broken' }, 'b1');
      const { run } = yield* build({}, 'b2');
      const listed = yield* builds;
      assert.deepStrictEqual(
        Arr.map(listed, (b) => b.id),
        [run.buildId],
      );
      const left = yield* sh('ls -A llama.cpp/builds');
      assert.strictEqual(left, run.buildId);
    }),
  );

  it.effect('a cancel ends every process of the build, a compiler that ignores SIGTERM included (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* start({ FAKE: 'hang' });
      const pid = yield* compiler;
      const sid = yield* sh(`ps -o sid= -p ${pid}`);
      const session = Number(sid);
      const members = yield* membersOf(session);
      assert.include(members, pid);
      const second = yield* send('POST', '/run', { to: null, values: {}, jobs: null });
      assert.strictEqual(second.status, 409);
      assert.deepInclude(second.json, { _tag: 'LlamaBuildRunning' });
      const run = yield* read(LlamaBuildRun)('POST', '/run/cancel');
      assert.deepInclude(run, { status: 'cancelled', step: 'compile', error: null });
      assert.isFalse(pidAlive(pid));
      const left = yield* membersOf(session);
      assert.deepStrictEqual(left, []);
      const again = yield* send('POST', '/run/cancel');
      assert.strictEqual(again.status, 409);
      assert.deepInclude(again.json, { _tag: 'LlamaBuildNotRunning' });
      // The lock is given back.
      const next = yield* build();
      assert.strictEqual(next.run.status, 'done');
    }),
  );

  it.effect('the stop of the app ends the build and its processes (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* start({ FAKE: 'hang' });
      const pid = yield* compiler;
      const shutdown = yield* Shutdown;
      yield* shutdown.run;
      assert.isFalse(pidAlive(pid));
      const refused = yield* send('POST', '/run', { to: null, values: {}, jobs: null });
      assert.strictEqual(refused.status, 409);
    }),
  );

  it.effect('no build during a benchmark or a quality run, nor the reverse (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const lock = yield* ServerLock;
      const request = { to: null, values: {}, jobs: null };
      yield* lock.takeForQuality;
      const quality = yield* send('POST', '/run', request);
      assert.deepInclude(quality.json, { _tag: 'QualityRunning' });
      yield* lock.releaseQuality;
      yield* start({ FAKE: 'hang' });
      yield* compiler;
      const refused = yield* Effect.all([Effect.flip(lock.takeForQuality), Effect.flip(lock.forBench(Effect.void))]);
      assert.deepStrictEqual(
        Arr.map(refused, ({ _tag }) => _tag),
        ['LlamaBuildRunning', 'LlamaBuildRunning'],
      );
      yield* send('POST', '/run/cancel');
      yield* lock.registerBench(Effect.succeed(true));
      const bench = yield* send('POST', '/run', request);
      assert.deepInclude(bench.json, { _tag: 'BenchRunning' });
    }),
  );

  it.effect('a build is refused for a tag unknown, a program missing or an invalid option (#253)', () =>
    Effect.gen(function* () {
      const early = yield* send('POST', '/run', { to: null, values: {}, jobs: null });
      assert.deepInclude(early.json, { _tag: 'LlamaRepoMissing' });
      yield* prepare;
      const tag = yield* send('POST', '/run', { to: 'b9', values: {}, jobs: null });
      assert.strictEqual(tag.status, 404);
      const bodies = [
        { to: null, values: { 'A=1 -B': 'x' }, jobs: null },
        { to: null, values: { GGML_CUDA: 'ON\nX:BOOL=ON' }, jobs: null },
        { to: null, values: {}, jobs: 0 },
        { to: '--all', values: {}, jobs: null },
      ];
      const refused = yield* Effect.forEach(bodies, (body) => send('POST', '/run', body));
      assert.deepStrictEqual(
        Arr.map(refused, ({ status }) => status),
        [400, 400, 400, 400],
      );
      yield* sh(`rm tools/cmake; printf '#!/bin/sh\\necho 3.9.1\\n' > tools/cmake; chmod +x tools/cmake`);
      const old = yield* send('POST', '/run', { to: null, values: {}, jobs: null });
      assert.strictEqual(old.status, 409);
      assert.deepInclude(old.json, { _tag: 'LlamaToolMissing', message: 'CMake 3.9.1 is too old' });
    }),
  );

  it.effect('the options come from CMake, and those of the build in use from its CMakeCache.txt (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      const { options, version } = yield* read(LlamaOptions)('POST', '/options', { to: 'b1' });
      assert.strictEqual(version.tag, 'b1');
      assert.deepStrictEqual(
        Arr.map(options, ({ name, value, advanced }) => [name, value, advanced]),
        [
          ['GGML_CUDA', 'OFF', false],
          ['GGML_CUDA_FA_QUANTS', 'q8_0-q8_0;f16-f16', false],
          ['GGML_NATIVE', 'ON', false],
          ['CMAKE_BUILD_TYPE', 'Release', true],
          ['GGML_CCACHE_FOUND', '/usr/bin/ccache', true],
        ],
      );
      const folder = yield* Folder;
      const settings = yield* SettingsRepo;
      yield* sh(`mkdir -p mine/bin; cp '${FAKE_CMAKE}' mine/bin/llama-server; ln -s mine/bin/llama-server server`);
      yield* settings.patch({ binary: `${folder}/server` });
      const missing = yield* send('POST', '/options/import', { to: null });
      assert.strictEqual(missing.status, 404);
      assert.deepInclude(missing.json, { _tag: 'BuildOptionsMissing' });
      yield* sh("printf 'GGML_CUDA:BOOL=ON\\nGGML_NATIVE:BOOL=ON\\nMINE:UNINITIALIZED=1\\n' > mine/CMakeCache.txt");
      const imported = yield* read(LlamaImportedOptions)('POST', '/options/import', { to: null });
      assert.deepStrictEqual(imported.values, { GGML_CUDA: 'ON', MINE: '1' });
      assert.isTrue(Str.endsWith('/mine/CMakeCache.txt')(imported.path));
      // A build llama-webui made gives back what it was asked for.
      const { run } = yield* build({ GGML_NATIVE: 'OFF' });
      yield* send('POST', `/builds/${run.buildId}/use`);
      const own = yield* read(LlamaImportedOptions)('POST', '/options/import', { to: null });
      assert.deepStrictEqual(own.values, { GGML_NATIVE: 'OFF' });
    }),
  );

  it.effect('the options are not read during a benchmark or a quality run, unless they are known', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* read(LlamaOptions)('POST', '/options', { to: 'b1' });
      const lock = yield* ServerLock;
      yield* lock.takeForQuality;
      const known = yield* send('POST', '/options', { to: 'b1' });
      const quality = yield* send('POST', '/options', { to: 'b2' });
      assert.deepStrictEqual([known.status, quality.status], [200, 409]);
      assert.deepInclude(quality.json, { _tag: 'QualityRunning' });
      yield* lock.releaseQuality;
      yield* lock.registerBench(Effect.succeed(true));
      const bench = yield* send('POST', '/options', { to: 'b2' });
      assert.deepInclude(bench.json, { _tag: 'BenchRunning' });
      yield* lock.registerBench(Effect.succeed(false));
      // The lock is given back after a read.
      yield* read(LlamaOptions)('POST', '/options', { to: 'b2' });
      yield* lock.takeForQuality;
    }),
  );

  it.effect('the options are not read during a build, unless they are known (#253)', () =>
    Effect.gen(function* () {
      yield* prepare;
      yield* read(LlamaOptions)('POST', '/options', { to: 'b1' });
      yield* start({ FAKE: 'hang' });
      yield* compiler;
      const known = yield* send('POST', '/options', { to: 'b1' });
      const other = yield* send('POST', '/options', { to: 'b2' });
      assert.deepStrictEqual([known.status, other.status], [200, 409]);
      assert.deepInclude(other.json, { _tag: 'LlamaBuildRunning' });
      yield* send('POST', '/run/cancel');
    }),
  );
});
