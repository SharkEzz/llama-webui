import { assert, layer } from '@effect/vitest';
import { type ProfileInput, type ServerState, ServerView } from '@llama-webui/shared';
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Schema,
  Scope,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { SqlClient } from 'effect/sql';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { AppInfo } from '../config/AppInfo.ts';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { isAlive } from '../llama/procScan.ts';
import { LogRing } from '../logs/LogRing.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { ServerTest } from '../testing/http.ts';
import { FAKE, fakeOutside, freePort, httpStub, TLS_ARGS } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { Supervisor } from './Supervisor.ts';

/** The API as the app serves it, on a real server, with the services it uses; the settings name the fake. */
const Served = serve(ApiRoutes).pipe(
  Layer.provideMerge(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const settings = yield* SettingsRepo;
        yield* settings.patch({ binary: FAKE });
      }),
    ).pipe(Layer.provideMerge(ServicesTest)),
  ),
  Layer.provideMerge(ServerTest),
);

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** The status and (when it is JSON) the value of a raw reply. */
const send = Effect.fnUntraced(function* (method: 'GET' | 'POST' | 'DELETE', path: string, body?: string) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(path);
  const request = body === undefined ? base : HttpClientRequest.bodyText(base, body, 'application/json');
  const res = yield* client.execute(request);
  const text = yield* res.text;
  const isJson = Option.exists(Option.fromNullishOr(res.headers['content-type']), Str.startsWith('application/json'));
  const json: unknown = isJson && Str.isNonEmpty(text) ? yield* parseJson(text) : undefined;
  return { status: res.status, text, json };
});

/** A launch of `profileId` through `/api/server/<what>`: its status and its view. */
const launch = Effect.fnUntraced(function* (what: 'start' | 'switch', profileId: number) {
  const reply = yield* send('POST', `/api/server/${what}`, `{"profileId":${profileId}}`);
  return { status: reply.status, json: reply.json };
});

const viewOf = (json: unknown) => Schema.decodeUnknownEffect(ServerView)(json);

/** A profile of the fake on a free port (or `port`), its `env` holding the `FAKE_*` variables. */
const profileOf = Effect.fnUntraced(function* (name: string, more: Partial<ProfileInput> = {}) {
  const repo = yield* ProfilesRepo;
  const port = more.port ?? (yield* freePort);
  return yield* repo.create({ name, model: 'm.gguf', args: [], env: {}, ...more, port });
});

/** The state, once `ok` holds (looked at every 10 ms, for 5 s at most). */
const stateWhen = Effect.fnUntraced(function* (ok: (state: ServerState) => boolean) {
  const supervisor = yield* Supervisor;
  return yield* supervisor.state.pipe(
    Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: ok }),
    Effect.timeout('5 seconds'),
  );
});

const kindIs = (kind: ServerState['kind']) => (state: ServerState) => state.kind === kind;

const pidOf = (state: ServerState): number => ('pid' in state && state.pid !== null ? state.pid : -1);

const defaultProfile = Effect.gen(function* () {
  const settings = yield* SettingsRepo;
  const current = yield* settings.get;
  return current.defaultProfileId;
});

const assertGone = (pid: number) => Effect.map(isAlive(pid), (alive) => assert.isTrue(pid > 0 && !alive, `${pid}`));

layer(Served, { excludeTestServices: true, buildPerTest: true })('ServerApi over HTTP', (it) => {
  it.effect('start answers 202 with the view, sets the default profile, and state then says ready', () =>
    Effect.gen(function* () {
      const profile = yield* profileOf('first');
      const started = yield* launch('start', profile.id);
      assert.strictEqual(started.status, 202);
      const view = yield* viewOf(started.json);
      const port = profile.port;
      assert.isDefined(port);
      assert.deepInclude(view.state, { kind: 'starting', profile: 'first', profileId: profile.id, port });
      assert.strictEqual(view.profileId, profile.id);
      assert.isTrue(Str.includes(`--port ${profile.port}`)(view.command ?? ''), view.command ?? '');
      const remembered = yield* defaultProfile;
      assert.strictEqual(remembered, profile.id);
      yield* stateWhen(kindIs('ready'));
      const state = yield* send('GET', '/api/server/state');
      assert.strictEqual(state.status, 200);
      const now = yield* viewOf(state.json);
      assert.deepInclude(now.state, { kind: 'ready', profileId: profile.id });
    }),
  );

  it.effect(
    'start of a profile that does not exist is a 404 ProfileNotFound; a profileId that is "1", true or missing is a 400 RequestInvalid',
    () =>
      Effect.gen(function* () {
        const missing = yield* launch('start', 999);
        assert.deepStrictEqual(missing, {
          status: 404,
          json: { _tag: 'ProfileNotFound', message: 'Profile not found' },
        });
        for (const body of ['{"profileId":"1"}', '{"profileId":true}', '{}']) {
          const refused = yield* send('POST', '/api/server/start', body);
          assert.strictEqual(refused.status, 400, body);
          assert.deepInclude(refused.json, { _tag: 'RequestInvalid' });
        }
      }),
  );

  it.effect(
    'a start that cannot launch is still a 202: crashed with its message, the profile remembered, restart takes it',
    () =>
      Effect.gen(function* () {
        const profile = yield* profileOf('nowhere', { cwd: '/no/such/folder' });
        const started = yield* launch('start', profile.id);
        assert.strictEqual(started.status, 202);
        const view = yield* viewOf(started.json);
        assert.deepInclude(view.state, { kind: 'crashed', message: 'directory not found: /no/such/folder' });
        assert.strictEqual(view.profileId, profile.id);
        const remembered = yield* defaultProfile;
        assert.strictEqual(remembered, profile.id);
        const repo = yield* ProfilesRepo;
        yield* repo.update({
          id: profile.id,
          input: { name: 'nowhere', model: 'm.gguf', args: [], env: {}, port: profile.port ?? 0 },
        });
        const restarted = yield* send('POST', '/api/server/restart');
        assert.strictEqual(restarted.status, 202);
        const after = yield* viewOf(restarted.json);
        assert.deepInclude(after.state, { kind: 'starting', profileId: profile.id });
      }),
  );

  it.effect(
    'start while a server runs is a 409 ServerAlreadyRunning; on a taken port a 409 PortInUse with by and pid',
    () =>
      Effect.gen(function* () {
        const first = yield* profileOf('first');
        const second = yield* profileOf('second');
        yield* launch('start', first.id);
        const again = yield* launch('start', second.id);
        assert.deepStrictEqual(again, {
          status: 409,
          json: { _tag: 'ServerAlreadyRunning', message: 'a server is already running' },
        });
        const stopped = yield* send('POST', '/api/server/stop');
        assert.strictEqual(stopped.status, 200);

        const port = yield* freePort;
        yield* fakeOutside({ port });
        const taken = yield* profileOf('taken', { port });
        const refused = yield* launch('start', taken.id);
        // The outside fake runs as `node`: /proc names no llama-server on the port, its pid is unknown.
        assert.deepStrictEqual(refused, {
          status: 409,
          json: {
            _tag: 'PortInUse',
            message: 'port in use by an external server (PID unknown)',
            port,
            by: 'llama-server',
            pid: null,
          },
        });
      }),
  );

  it.effect('switch stops the running profile and starts the other, which becomes the default', () =>
    Effect.gen(function* () {
      const first = yield* profileOf('first');
      const second = yield* profileOf('second');
      yield* launch('start', first.id);
      const running = yield* stateWhen(kindIs('ready'));
      const switched = yield* launch('switch', second.id);
      assert.strictEqual(switched.status, 202);
      const view = yield* viewOf(switched.json);
      assert.deepInclude(view.state, { kind: 'starting', profile: 'second', profileId: second.id });
      yield* assertGone(pidOf(running));
      const remembered = yield* defaultProfile;
      assert.strictEqual(remembered, second.id);
    }),
  );

  it.effect(
    'restart without any launch is a 409 NoProfileToRestart; after a stop it relaunches the last profile with its edits; of a deleted profile it is a 404; it leaves the default profile alone',
    () =>
      Effect.gen(function* () {
        const none = yield* send('POST', '/api/server/restart');
        assert.deepStrictEqual(none, {
          status: 409,
          text: none.text,
          json: { _tag: 'NoProfileToRestart', message: 'No profile to restart' },
        });

        const profile = yield* profileOf('edited');
        yield* launch('start', profile.id);
        yield* send('POST', '/api/server/stop');
        const settings = yield* SettingsRepo;
        yield* settings.patch({ defaultProfileId: null });
        const repo = yield* ProfilesRepo;
        yield* repo.update({
          id: profile.id,
          input: { name: 'edited', model: 'm.gguf', args: ['-c', '2048'], env: {}, port: profile.port ?? 0 },
        });
        const restarted = yield* send('POST', '/api/server/restart');
        assert.strictEqual(restarted.status, 202);
        const view = yield* viewOf(restarted.json);
        assert.deepInclude(view.state, { kind: 'starting', profileId: profile.id });
        assert.isTrue(Str.includes('-c 2048')(view.command ?? ''), view.command ?? '');
        const remembered = yield* defaultProfile;
        assert.isNull(remembered);

        yield* send('POST', '/api/server/stop');
        yield* repo.remove(profile.id);
        const deleted = yield* send('POST', '/api/server/restart');
        assert.deepStrictEqual(deleted.json, { _tag: 'ProfileNotFound', message: 'Profile not found' });
        assert.strictEqual(deleted.status, 404);
      }),
  );

  it.effect('start of a profile whose device llama-server does not list is a 409 that names it (#214)', () =>
    Effect.gen(function* () {
      const gone = yield* profileOf('gone', { args: ['-dev', 'CUDA0,Vulkan3'] });
      const refused = yield* launch('start', gone.id);
      assert.deepStrictEqual(refused, {
        status: 409,
        json: {
          _tag: 'DeviceNotFound',
          message:
            'llama-server has no device Vulkan3 (it lists CUDA0, CUDA1): change the devices of the profile, or the llama.cpp build',
          missing: ['Vulkan3'],
          available: ['CUDA0', 'CUDA1'],
        },
      });
      const supervisor = yield* Supervisor;
      const state = yield* supervisor.state;
      assert.deepStrictEqual(state, { kind: 'idle' });
      const remembered = yield* defaultProfile;
      assert.isNull(remembered);
      const known = yield* profileOf('known', { args: ['-dev', 'cuda1,CUDA0', '-devd', 'none'] });
      const started = yield* launch('start', known.id);
      assert.strictEqual(started.status, 202);
    }),
  );

  it.effect('a variable that names a missing device is refused too, though it fails a listing (#264)', () =>
    Effect.gen(function* () {
      for (const variable of ['LLAMA_ARG_DEVICE', 'MTMD_BACKEND_DEVICE']) {
        const gone = yield* profileOf(`gone ${variable}`, { args: ['-dev', 'ROCm0'], env: { [variable]: 'Vulkan3' } });
        const refused = yield* launch('start', gone.id);
        assert.strictEqual(refused.status, 409, variable);
        assert.deepInclude(refused.json, {
          _tag: 'DeviceNotFound',
          missing: ['Vulkan3', 'ROCm0'],
          available: ['CUDA0', 'CUDA1'],
        });
      }
    }),
  );

  it.effect('the devices are those of the environment of the launch (#214)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      yield* settings.patch({ env: { CUDA_VISIBLE_DEVICES: '1' } });
      const hidden = yield* profileOf('hidden', { args: ['-dev', 'CUDA1'] });
      const refused = yield* launch('start', hidden.id);
      assert.deepInclude(refused.json, { _tag: 'DeviceNotFound', missing: ['CUDA1'], available: ['CUDA0'] });
      const none = yield* profileOf('no card', { args: ['-dev', 'CUDA0'], env: { CUDA_VISIBLE_DEVICES: '' } });
      const empty = yield* launch('start', none.id);
      assert.deepInclude(empty.json, { _tag: 'DeviceNotFound', missing: ['CUDA0'], available: [] });
      // The variable of the profile wins over the settings': it shows both cards again.
      const own = yield* profileOf('own', { args: ['-dev', 'CUDA1'], env: { CUDA_VISIBLE_DEVICES: '0,1' } });
      const started = yield* launch('start', own.id);
      assert.strictEqual(started.status, 202);
    }),
  );

  it.effect('a switch or a restart to a device that is not listed keeps the running server (#214)', () =>
    Effect.gen(function* () {
      const profiles = yield* ProfilesRepo;
      const running = yield* profileOf('running');
      yield* launch('start', running.id);
      const before = yield* stateWhen(kindIs('ready'));
      const gone = yield* profileOf('gone', { args: ['--device', 'ROCm0'] });
      const switched = yield* launch('switch', gone.id);
      assert.strictEqual(switched.status, 409);
      assert.deepInclude(switched.json, { _tag: 'DeviceNotFound', missing: ['ROCm0'] });
      const { id, source: _source, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = running;
      yield* profiles.update({ id, input: { ...input, args: ['-dev', 'ROCm0'] } });
      const restarted = yield* send('POST', '/api/server/restart');
      assert.strictEqual(restarted.status, 409);
      const supervisor = yield* Supervisor;
      const after = yield* supervisor.state;
      assert.deepStrictEqual(after, before);
    }),
  );

  it.effect('a device list that cannot be read refuses nothing (#214)', () =>
    Effect.gen(function* () {
      const profile = yield* profileOf('unlisted', { args: ['-dev', 'Vulkan3'], env: { FAKE_LIST_FAIL: '1' } });
      const started = yield* launch('start', profile.id);
      assert.strictEqual(started.status, 202);
    }),
  );

  it.effect('a stored variable of a reserved flag refuses the launch and keeps the running server (#187)', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const running = yield* profileOf('clean');
      yield* launch('start', running.id);
      const before = yield* stateWhen(kindIs('ready'));
      const old = yield* profileOf('old', {
        env: { LLAMA_ARG_MMPROJ: '/m/p.gguf', LLAMA_ARG_SPEC_TYPE: 'draft-mtp', LLAMA_ARG_PORT: '1' },
      });
      const switched = yield* launch('switch', old.id);
      assert.deepStrictEqual(switched, {
        status: 409,
        json: {
          _tag: 'VariableReserved',
          message:
            'The variables of the profile set LLAMA_ARG_MMPROJ, LLAMA_ARG_SPEC_TYPE, which llama-webui manages: remove them and use the profile fields (Multimodal projector, Speculative decoding) instead',
          variables: ['LLAMA_ARG_MMPROJ', 'LLAMA_ARG_SPEC_TYPE'],
        },
      });
      yield* sql`INSERT INTO settings(key, value_json) VALUES ('env', '{"LLAMA_ARG_MODEL_DRAFT":"/m/d.gguf"}')`;
      const restarted = yield* send('POST', '/api/server/restart');
      assert.strictEqual(restarted.status, 409);
      assert.deepInclude(restarted.json, {
        _tag: 'VariableReserved',
        message:
          'The variables of Settings set LLAMA_ARG_MODEL_DRAFT, which llama-webui manages: remove it and use the profile fields (Draft model) instead',
      });
      const supervisor = yield* Supervisor;
      const after = yield* supervisor.state;
      assert.deepStrictEqual(after, before);
    }),
  );

  it.effect('a stored variable of a flag llama-webui always passes has no effect and refuses no launch (#187)', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO settings(key, value_json) VALUES ('env', '{"LLAMA_ARG_HOST":"0.0.0.0","LLAMA_ARG_MODEL":"x"}')`;
      const profile = yield* profileOf('harmless', { env: { LLAMA_ARG_PORT: '1', LLAMA_ARG_ENDPOINT_SLOTS: '0' } });
      const started = yield* launch('start', profile.id);
      assert.strictEqual(started.status, 202);
    }),
  );

  it.effect('stop answers 200 once llama-server exited, and keeps the command and the profile of the view', () =>
    Effect.gen(function* () {
      const profile = yield* profileOf('stopped');
      const started = yield* launch('start', profile.id);
      const before = yield* viewOf(started.json);
      const running = yield* stateWhen(kindIs('ready'));
      const stopped = yield* send('POST', '/api/server/stop');
      assert.strictEqual(stopped.status, 200);
      const view = yield* viewOf(stopped.json);
      assert.deepStrictEqual(view, {
        state: { kind: 'idle' },
        command: before.command,
        authenticated: false,
        profileId: profile.id,
      });
      yield* assertGone(pidOf(running));
    }),
  );

  it.effect(
    "props: llama-server's JSON when ready; a 409 ServerNotReady when idle or starting; a 502 for an error status, for a body that is not JSON (#37) or not an object (#115) and for no answer",
    () =>
      Effect.gen(function* () {
        const notReady = { status: 409, json: { _tag: 'ServerNotReady', message: 'Server not ready' } };
        const idle = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual({ status: idle.status, json: idle.json }, notReady);

        const slow = yield* profileOf('slow', { env: { FAKE_LOAD_MS: '2000' } });
        yield* launch('start', slow.id);
        const starting = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual({ status: starting.status, json: starting.json }, notReady);
        yield* send('POST', '/api/server/stop');

        const profile = yield* profileOf('ready');
        yield* launch('start', profile.id);
        yield* stateWhen(kindIs('ready'));
        const ready = yield* send('GET', '/api/server/props');
        assert.strictEqual(ready.status, 200);
        assert.deepInclude(ready.json, { total_slots: 1 });
        yield* send('POST', '/api/server/stop');

        // A server started by hand, whose /props answers badly, then not at all.
        let mode: 'status' | 'text' | 'array' = 'status';
        const stubScope = yield* Scope.make();
        const stub = yield* httpStub((req, res) => {
          if (req.url === '/health') res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
          else if (mode === 'status') res.writeHead(500).end('{}');
          else res.writeHead(200, { 'content-type': 'application/json' }).end(mode === 'text' ? '<html>' : '[]');
        }).pipe(Scope.provide(stubScope));
        const supervisor = yield* Supervisor;
        const detected = yield* supervisor.detectExternal(stub.port);
        assert.isTrue(detected);
        const status = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual(status.json, { _tag: 'PropsUnavailable', message: 'llama-server /props: HTTP 500' });
        assert.strictEqual(status.status, 502);
        mode = 'text';
        const text = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual(text.json, {
          _tag: 'PropsUnavailable',
          message: 'llama-server /props: the reply is not JSON',
        });
        assert.strictEqual(text.status, 502);
        mode = 'array';
        const array = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual(array.json, {
          _tag: 'PropsUnavailable',
          message: 'llama-server /props: the reply is not a JSON object',
        });
        assert.strictEqual(array.status, 502);
        yield* Scope.close(stubScope, Exit.void);
        const silent = yield* send('GET', '/api/server/props');
        assert.deepStrictEqual(silent.json, {
          _tag: 'PropsUnavailable',
          message: 'llama-server is not responding on /props',
        });
        assert.strictEqual(silent.status, 502);
      }),
  );

  it.effect('GET /api/state: the view, the next log number and the boot id', () =>
    Effect.gen(function* () {
      const ring = yield* LogRing;
      yield* ring.push('a line');
      const { bootId } = yield* AppInfo;
      const supervisor = yield* Supervisor;
      const view = yield* supervisor.view;
      const snapshot = yield* send('GET', '/api/state');
      assert.strictEqual(snapshot.status, 200);
      assert.deepStrictEqual(snapshot.json, { server: view, logSeq: 1, bootId });
    }),
  );

  it.effect('the server routes answer 409 A benchmark is running while the runner is busy', () =>
    Effect.gen(function* () {
      const runner = yield* BenchRunner;
      const fs = yield* FileSystem.FileSystem;
      const model = yield* fs.makeTempFileScoped({ suffix: '.gguf' });
      const a = yield* profileOf('A');
      // A sweep request held in its check: the runner is claimed, nothing is stopped.
      const checked = yield* Deferred.make<void>();
      const request = yield* Effect.forkChild(
        runner.startSweep({
          files: { modelPath: model, mmprojPath: null, draftPath: null },
          stopServer: true,
          check: Deferred.succeed(checked, undefined).pipe(Effect.andThen(Effect.never)),
          prepare: Effect.die('not reached'),
        }),
      );
      yield* Deferred.await(checked);
      const busy = { _tag: 'BenchRunning', message: 'A benchmark is running' };
      const unknown = { _tag: 'ProfileNotFound', message: 'Profile not found' };
      for (const what of ['start', 'switch'] as const) {
        const missing = yield* launch(what, 999);
        assert.deepStrictEqual(missing, { status: 404, json: unknown });
        const refused = yield* launch(what, a.id);
        assert.deepStrictEqual(refused, { status: 409, json: busy });
      }
      for (const what of ['restart', 'stop'] as const) {
        const refused = yield* send('POST', `/api/server/${what}`);
        assert.deepStrictEqual([refused.status, refused.json], [409, busy]);
      }
      const state = yield* (yield* Supervisor).state;
      assert.strictEqual(state.kind, 'idle');
      yield* Fiber.interrupt(request);
      const started = yield* launch('start', a.id);
      assert.strictEqual(started.status, 202);
      yield* stateWhen(kindIs('ready'));
    }),
  );

  it.effect('the server routes answer 409 A quality benchmark is running while a quality run holds the lock', () =>
    Effect.gen(function* () {
      const lock = yield* ServerLock;
      const a = yield* profileOf('A');
      const b = yield* profileOf('B');
      const started = yield* launch('start', a.id);
      assert.strictEqual(started.status, 202);
      const ready = yield* stateWhen(kindIs('ready'));
      yield* lock.takeForQuality;
      const held = { _tag: 'QualityRunning', message: 'A quality benchmark is running' };
      const stop = yield* send('POST', '/api/server/stop');
      assert.deepStrictEqual([stop.status, stop.json], [409, held]);
      const restart = yield* send('POST', '/api/server/restart');
      assert.deepStrictEqual([restart.status, restart.json], [409, held]);
      for (const what of ['start', 'switch'] as const) {
        const refused = yield* launch(what, b.id);
        assert.deepStrictEqual(refused, { status: 409, json: held });
      }
      const state = yield* (yield* Supervisor).state;
      assert.deepStrictEqual([state.kind, pidOf(state)], ['ready', pidOf(ready)]);
      yield* lock.releaseQuality;
      const stopped = yield* send('POST', '/api/server/stop');
      assert.strictEqual(stopped.status, 200);
      yield* assertGone(pidOf(ready));
    }),
  );

  it.effect('props of a server with an API key: the key of its profile, then that of the settings (#236)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const own = yield* profileOf('own', { args: ['--api-key', 'k-profile'] });
      yield* launch('start', own.id);
      yield* stateWhen(kindIs('ready'));
      const byProfile = yield* send('GET', '/api/server/props');
      assert.strictEqual(byProfile.status, 200);
      yield* send('POST', '/api/server/stop');

      yield* settings.patch({ apiKey: 'k-settings' });
      const plain = yield* profileOf('plain');
      const started = yield* launch('start', plain.id);
      const view = yield* viewOf(started.json);
      assert.isTrue(view.authenticated);
      assert.isFalse(Str.includes('k-settings')(view.command ?? ''), view.command ?? '');
      yield* stateWhen(kindIs('ready'));
      const bySettings = yield* send('GET', '/api/server/props');
      assert.strictEqual(bySettings.status, 200);
      yield* send('POST', '/api/server/stop');
    }),
  );

  it.effect('props of an external server with an API key: refused until the settings have it (#236)', () =>
    Effect.gen(function* () {
      const supervisor = yield* Supervisor;
      const settings = yield* SettingsRepo;
      const port = yield* freePort;
      yield* fakeOutside({ port, env: { LLAMA_API_KEY: 'k-outside' } });
      const detected = yield* supervisor.detectExternal(port);
      assert.isTrue(detected);
      const refused = yield* send('GET', '/api/server/props');
      assert.strictEqual(refused.status, 502);
      assert.deepStrictEqual(refused.json, {
        _tag: 'PropsUnavailable',
        message: 'llama-server refuses the API key (HTTP 401): set the right one in Settings',
      });
      yield* settings.patch({ apiKey: 'k-outside' });
      const read = yield* send('GET', '/api/server/props');
      assert.strictEqual(read.status, 200);
    }),
  );

  it.effect('state and props of a server with a self-signed certificate (#238)', () =>
    Effect.gen(function* () {
      const profile = yield* profileOf('secure', { args: [...TLS_ARGS] });
      const started = yield* launch('start', profile.id);
      const view = yield* viewOf(started.json);
      assert.deepInclude(view.state, { kind: 'starting', https: true });
      yield* stateWhen(kindIs('ready'));
      const read = yield* send('GET', '/api/server/props');
      assert.strictEqual(read.status, 200);
      yield* send('POST', '/api/server/stop');
    }),
  );
});
