import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import {
  DEFAULT_SETTINGS,
  type ModelPlacement,
  type Profile,
  type ServerState,
  type WsMessage,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  type Scope,
  String as Str,
} from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import * as Db from '../db/Db.ts';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { isAlive } from '../llama/procScan.ts';
import { LogRing } from '../logs/LogRing.ts';
import { DryRuns } from '../memory/DryRuns.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { FAKE, fakeOutside, freePort } from '../testing/llama.ts';
import { WsHub } from '../ws/WsHub.ts';
import { Placement } from './Placement.ts';

const MiB = 1024 ** 2;

/** What the hub of the test was given to publish, in order. */
class Published extends Context.Service<Published, Ref.Ref<ReadonlyArray<WsMessage>>>()(
  '@llama-webui/app/server/monitor/Placement.test/Published',
) {}

/** A hub that records what is published. */
const RecordingHub = Layer.effect(
  WsHub,
  Effect.gen(function* () {
    const published = yield* Published;
    return {
      publish: Effect.fn((message: WsMessage) => Ref.update(published, Arr.append(message))),
      size: Effect.succeed(0),
      attach: Effect.fn(() => Effect.void),
    };
  }),
);

/** The supervisor with a short poll, on a ring of `capacity` lines, the client, a recording hub and Node. */
const supervisorOn = (capacity: number) =>
  Supervisor.layerWith({ killTimeout: '2 seconds', healthPoll: '50 millis' }).pipe(
    Layer.provideMerge(Layer.mergeAll(LogRing.layerWith({ capacity }), LlamaHttp.layer, DryRuns.layerNone)),
    Layer.provideMerge(Layer.mergeAll(RecordingHub, SettingsRepo.layer)),
    Layer.provideMerge(Layer.effect(Published, Ref.make<ReadonlyArray<WsMessage>>([]))),
    Layer.provideMerge(Db.layerAt(':memory:')),
    Layer.provideMerge(NodeServices.layer),
  );

type Services =
  | Supervisor
  | LogRing
  | LlamaHttp
  | WsHub
  | Published
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
  | Scope.Scope;

/** `test` on a supervisor of its own and a ring of `capacity` lines, ended (its server stopped) with the test. */
const fresh =
  (capacity: number) =>
  <A, E>(test: Effect.Effect<A, E, Services>) =>
    Layer.build(supervisorOn(capacity)).pipe(
      Effect.flatMap((context) => Effect.provideContext(test, context)),
      Effect.scoped,
    );

/** The placement, built now on what the test's scope holds, without the machine's GPUs (the same result in CI). */
const buildPlacement = Layer.build(Placement.layerWith({ gpus: Effect.succeed([]) })).pipe(
  Effect.map(Context.get(Placement)),
);

let nextId = 1;

/** Starts the fake on a free port, its `env` holding the `FAKE_*` variables. */
const startFake = Effect.fnUntraced(function* (env: Readonly<Record<string, string>> = {}) {
  const supervisor = yield* Supervisor;
  const profile: Profile = {
    id: nextId++,
    name: 'fake',
    model: 'm.gguf',
    args: [],
    env: { ...env },
    port: yield* freePort,
    source: 'ui',
    createdAt: 0,
    updatedAt: 0,
  };
  const cmd = yield* buildCommand({ profile, settings: { ...DEFAULT_SETTINGS, binary: FAKE } });
  yield* supervisor.start(cmd);
});

/** The lines of `testdata/llama-server-load.txt`, its launch line first. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../testdata/llama-server-load.txt'));
  return Str.split(Str.trimEnd(text), '\n');
});

const pushAll = Effect.fnUntraced(function* (texts: ReadonlyArray<string>) {
  const ring = yield* LogRing;
  yield* Effect.forEach(texts, ring.push, { discard: true });
});

/** The placements published, in order. */
const placements = Effect.gen(function* () {
  const published = yield* Published;
  const messages = yield* Ref.get(published);
  return Arr.flatMap(messages, (message): ReadonlyArray<ModelPlacement | null> =>
    message.type === 'placement' ? [message.payload] : [],
  );
});

/** Every 10 ms until `ok` holds, for 5 s at most. */
const when =
  <A>(ok: (a: A) => boolean) =>
  <E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: ok }), Effect.timeout('5 seconds'));

const stateWhen = (ok: (state: ServerState) => boolean) =>
  Effect.flatMap(Supervisor, (supervisor) => supervisor.state.pipe(when(ok)));

/** The pid a state names, -1 when it names none. */
const pidOf = (state: ServerState): number => ('pid' in state && state.pid !== null ? state.pid : -1);

const assertGone = (pid: number) => Effect.map(isAlive(pid), (alive) => assert.isTrue(pid > 0 && !alive, `${pid}`));

const sizes = Arr.map((p: ModelPlacement | null) => (p === null ? null : p.buffers.length));

const bufferOf = (p: ModelPlacement | null, device: string) =>
  Arr.findFirst(p?.buffers ?? [], (b) => b.device === device);

/** llama.cpp's prefix of a line (“0.00.000.493 I ”) taken off. */
const withoutPrefix = Str.replace(/^\d+\.\d+(?:\.\d+)*\s+[IWEDT]\s+/, '');

layer(NodeServices.layer, { excludeTestServices: true })('Placement', (it) => {
  it.effect(
    'Placement: replays the ring at construction without a message, follows new lines and the server state',
    () =>
      fresh(100)(
        Effect.gen(function* () {
          const supervisor = yield* Supervisor;
          const lines = yield* fixture;
          yield* startFake();
          yield* pushAll(lines);

          const placement = yield* buildPlacement;
          const replayed = yield* placement.current;
          assert.deepStrictEqual(replayed?.layers, { offloaded: 49, total: 49 });
          const atConstruction = yield* placements;
          assert.deepStrictEqual(atConstruction, []);

          // A line that changes nothing, then one that does.
          yield* pushAll([
            'srv  log_server_r: request: POST /completion',
            'load_tensors:        CUDA1 model buffer size =     1.00 MiB',
          ]);
          const grown = yield* placements.pipe(when((ps) => ps.length >= 1));
          // The same five devices, CUDA1 grew: a change.
          assert.deepStrictEqual(sizes(grown), [5]);
          const current = yield* placement.current;
          assert.deepStrictEqual(current, grown[0]);
          assert.deepStrictEqual(
            Option.map(bufferOf(current, 'CUDA1'), (b) => b.modelBytes),
            Option.some((11715.43 + 1) * MiB),
          );

          const ready = yield* stateWhen((state) => state.kind === 'ready');
          yield* supervisor.stop;
          const stopped = yield* placements.pipe(when((ps) => ps.length >= 2));
          assert.deepStrictEqual(sizes(stopped), [5, null]);
          const afterStop = yield* placement.current;
          assert.isNull(afterStop);
          yield* assertGone(pidOf(ready));

          // Started again, the load logged again: its placement again.
          yield* startFake();
          yield* pushAll(lines);
          const again = yield* placement.current.pipe(when((p) => p?.buffers.length === 5));
          assert.deepStrictEqual(again?.layers, { offloaded: 49, total: 49 });
          const all = yield* placements;
          assert.deepStrictEqual(Arr.last(all), Option.some(again));
          const running = yield* supervisor.state;
          yield* supervisor.stop;
          yield* assertGone(pidOf(running));
        }),
      ),
  );

  it.effect('Placement: an external server has no placement even if the ring holds an old launch', () =>
    fresh(100)(
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const lines = yield* fixture;
        yield* pushAll(lines);
        const port = yield* freePort;
        const outside = yield* fakeOutside({ port });
        const detected = yield* supervisor.detectExternal(port);
        assert.isTrue(detected);

        const placement = yield* buildPlacement;
        const external = yield* placement.current;
        assert.isNull(external);
        const atConstruction = yield* placements;
        assert.deepStrictEqual(atConstruction, []);

        // A server that writes the whole load, then crashes: no placement once crashed.
        const load = Arr.map(Arr.drop(lines, 1), withoutPrefix);
        assert.isFalse(Arr.some(load, (line) => Str.includes('|')(line)));
        yield* Effect.sync(() => outside.child.kill('SIGKILL'));
        yield* supervisor.recheckExternal.pipe(
          Effect.andThen(supervisor.state),
          when((state) => state.kind === 'idle'),
        );
        // Gone once Node has reaped it.
        yield* isAlive(outside.pid).pipe(when((alive) => !alive));
        yield* assertGone(outside.pid);
        yield* startFake({ FAKE_EXIT_LINES: Arr.join(load, '|') });
        const crashed = yield* stateWhen((state) => state.kind === 'crashed');
        assert.deepInclude(crashed, { kind: 'crashed', exitCode: 1 });
        const seen = yield* placements.pipe(
          when((ps) => ps.length >= 2 && Option.exists(Arr.last(ps), (p) => p === null)),
        );
        assert.isNotNull(seen[0]);
        const afterCrash = yield* placement.current;
        assert.isNull(afterCrash);
        // The crashed server is gone: its pid from the state it started in.
        const published = yield* Published;
        const messages = yield* Ref.get(published);
        const starting = Arr.findLast(
          messages,
          (m) => m.type === 'server-state' && m.payload.state.kind === 'starting',
        );
        const started = Option.getOrThrow(starting);
        assert(started.type === 'server-state');
        yield* assertGone(pidOf(started.payload.state));
      }),
    ),
  );

  it.effect('Placement: the launch evicted from the ring keeps the placement of the same server', () =>
    fresh(5)(
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const ring = yield* LogRing;
        const published = yield* Published;
        yield* startFake({ FAKE_LOAD_MS: '1500' });
        // The fake's own lines written: the next ones are the test's.
        yield* ring.since(0).pipe(when(Arr.some((line) => Str.includes('srv  main: cwd ')(line.text))));
        const launchSeq = yield* ring.seq;
        yield* pushAll([
          '[llama-webui] launch: llama-server -m other.gguf',
          'llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15683 MiB free',
          'load_tensors: offloaded 10/33 layers to GPU',
          'load_tensors:        CUDA0 model buffer size =  1000.00 MiB',
        ]);
        const placement = yield* buildPlacement;
        const read: ModelPlacement = {
          launchSeq,
          layers: { offloaded: 10, total: 33 },
          buffers: [{ device: 'CUDA0', busId: '0000:01:00.0', modelBytes: 1000 * MiB, kvBytes: 0, computeBytes: 0 }],
        };
        const replayed = yield* placement.current;
        assert.deepStrictEqual(replayed, read);

        // -lv 4 or a sweep: request logs push the launch line out of the ring.
        yield* pushAll(Arr.makeBy(5, (i) => `srv  log_server_r: request ${i}`));
        const held = yield* ring.since(0);
        assert.isFalse(Arr.some(held, (line) => Str.startsWith('[llama-webui] launch:')(line.text)));
        const ready = yield* stateWhen((state) => state.kind === 'ready');
        const whenReady = yield* placement.current;
        assert.deepStrictEqual(whenReady, read);

        // Stopped: forgotten, and only then (not when it turned ready, nor while it stopped).
        yield* supervisor.stop;
        yield* placements.pipe(when((ps) => ps.length >= 1));
        const messages = yield* Ref.get(published);
        const idle = Arr.findFirstIndex(
          messages,
          (message) => message.type === 'server-state' && message.payload.state.kind === 'idle',
        );
        const forgotten = Arr.findFirstIndex(messages, (message) => message.type === 'placement');
        const all = yield* placements;
        assert.deepStrictEqual(all, [null]);
        assert.isTrue(Option.getOrThrow(forgotten) > Option.getOrThrow(idle));
        const afterStop = yield* placement.current;
        assert.isNull(afterStop);
        yield* assertGone(pidOf(ready));
      }),
    ),
  );

  it.effect('Placement: falls back to /models/sse memory for a server without buffer logs', () =>
    fresh(50)(
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const placement = yield* Layer.build(
          Placement.layerWith({ gpus: Effect.succeed([{ busId: '0000:01:00.0', vendor: 'nvidia' }]) }),
        ).pipe(Effect.map(Context.get(Placement)));

        // FAKE_SSE=1 and no buffer size logs in LogRing -> SSE fallback.
        yield* startFake({ FAKE_SSE: '1', FAKE_LOAD_MS: '50' });
        const ready = yield* stateWhen((s) => s.kind === 'ready');
        assert(ready.kind === 'ready');
        const fromSse = yield* placement.current.pipe(when((p) => p?.source === 'sse'));
        assert.strictEqual(fromSse?.source, 'sse');
        assert.strictEqual(fromSse?.buffers[0]?.device, 'CUDA0');
        assert.strictEqual(fromSse?.buffers[0]?.busId, '0000:01:00.0');

        // Sleeping clears placement.
        const client = yield* LlamaHttp;
        yield* client.post(`http://127.0.0.1:${ready.port}/test/sleep`).pipe(Effect.scoped);
        yield* stateWhen((s) => s.kind === 'sleeping');
        const whileSleeping = yield* placement.current.pipe(when((p) => p === null));
        assert.isNull(whileSleeping);

        yield* supervisor.stop;
        yield* assertGone(pidOf(ready));
      }),
    ),
  );

  it.effect('Placement: restores the cached same-PID log placement after sleep and wake', () =>
    fresh(5)(
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const ring = yield* LogRing;
        const client = yield* LlamaHttp;
        yield* startFake({ FAKE_SSE: '1', FAKE_LOAD_MS: '150' });
        const ready = yield* stateWhen((state) => state.kind === 'ready');
        assert(ready.kind === 'ready');
        const baseUrl = `http://127.0.0.1:${ready.port}`;
        yield* ring.since(0).pipe(when(Arr.some((line) => Str.includes('srv  main: cwd ')(line.text))));
        yield* pushAll([
          '[llama-webui] launch: llama-server -m other.gguf',
          'llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15683 MiB free',
          'load_tensors: offloaded 10/33 layers to GPU',
          'load_tensors:        CUDA0 model buffer size =  1000.00 MiB',
        ]);
        const placement = yield* buildPlacement;
        const fromLogs = yield* placement.current;
        assert.deepStrictEqual(fromLogs?.layers, { offloaded: 10, total: 33 });
        yield* pushAll(Arr.makeBy(5, (i) => `srv  log_server_r: request ${i}`));

        yield* client.post(`${baseUrl}/test/sleep`).pipe(Effect.scoped);
        yield* stateWhen((state) => state.kind === 'sleeping');
        yield* placement.current.pipe(when((value) => value === null));
        yield* client.get(`${baseUrl}/slots`).pipe(Effect.scoped);
        yield* stateWhen((state) => state.kind === 'ready');
        const restored = yield* placement.current.pipe(when((value) => value !== null));
        assert.deepStrictEqual(restored, fromLogs);

        yield* supervisor.stop;
        yield* assertGone(ready.pid);
      }),
    ),
  );

  it.effect(
    'Placement: /models/sse completes the logged sizes once the launch left the ring, with its last report',
    () =>
      fresh(5)(
        Effect.gen(function* () {
          const supervisor = yield* Supervisor;
          const ring = yield* LogRing;
          const client = yield* LlamaHttp;
          yield* startFake({ FAKE_SSE: '1', FAKE_LOAD_MS: '1500', FAKE_SSE_WAKE_CONTEXT_MIB: '1024' });
          yield* ring.since(0).pipe(when(Arr.some((line) => Str.includes('srv  main: cwd ')(line.text))));
          yield* pushAll([
            '[llama-webui] launch: llama-server -m other.gguf',
            'llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15683 MiB free',
            'load_tensors: offloaded 10/33 layers to GPU',
            'load_tensors:        CUDA0 model buffer size = 12288.00 MiB',
          ]);
          const placement = yield* buildPlacement;
          const kvMib = (p: ModelPlacement | null) =>
            bufferOf(p, 'CUDA0').pipe(
              Option.map((b) => b.kvBytes / MiB),
              Option.getOrNull,
            );
          // Still loading: no report yet, and the logs gave no cache.
          const logged = yield* placement.current;
          assert.strictEqual(kvMib(logged), 0);
          yield* pushAll(Arr.makeBy(5, (i) => `srv  log_server_r: request ${i}`));
          const held = yield* ring.since(0);
          assert.isFalse(Arr.some(held, (line) => Str.startsWith('[llama-webui] launch:')(line.text)));

          const ready = yield* stateWhen((state) => state.kind === 'ready');
          assert(ready.kind === 'ready');
          const completed = yield* placement.current.pipe(when((p) => kvMib(p) !== 0));
          assert.strictEqual(kvMib(completed), 2048);
          assert.deepStrictEqual(completed?.layers, { offloaded: 10, total: 33 });
          const published = yield* placements;
          assert.deepStrictEqual(Arr.last(published), Option.some(completed));

          // Loaded again after a sleep with a smaller context: its report replaces the first one, not the logs.
          const baseUrl = `http://127.0.0.1:${ready.port}`;
          yield* client.post(`${baseUrl}/test/sleep`).pipe(Effect.scoped);
          yield* placement.current.pipe(when((value) => value === null));
          yield* client.get(`${baseUrl}/slots`).pipe(Effect.scoped);
          const woken = yield* placement.current.pipe(when((p) => kvMib(p) === 1024));
          assert.strictEqual(kvMib(woken), 1024);

          yield* supervisor.stop;
          yield* assertGone(ready.pid);
        }),
      ),
  );

  it.effect('Placement: the split of -sm tensor is that of the command launched, its variable included', () =>
    fresh(100)(
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const ring = yield* LogRing;
        yield* startFake({ LLAMA_ARG_TENSOR_SPLIT: '3/1' });
        const ready = yield* stateWhen((state) => state.kind === 'ready');
        yield* ring.since(0).pipe(when(Arr.some((line) => Str.includes('srv  main: cwd ')(line.text))));
        yield* pushAll([
          // What the log says of it is not read.
          '[llama-webui] launch: llama-server -m m.gguf -sm tensor -ts 1,1',
          'llama_prepare_model_devices: - device 0: CUDA0',
          'llama_prepare_model_devices: - device 1: CUDA1',
          'load_tensors: offloaded 10/10 layers to GPU',
          'load_tensors: Meta() model buffer size =   300.00 MiB',
        ]);
        const placement = yield* buildPlacement;
        const current = yield* placement.current;
        const weights = Arr.map(current?.buffers ?? [], (b) => [b.device, b.modelBytes / 1024 ** 2]);
        assert.deepStrictEqual(weights, [
          ['CUDA0', 300],
          ['CUDA1', 100],
        ]);
        yield* supervisor.stop;
        yield* assertGone(pidOf(ready));
      }),
    ),
  );

  it.effect(
    'Placement: the /models/sse fallback keeps what the logs told (PCI address, layers) once the launch left the ring',
    () =>
      fresh(5)(
        Effect.gen(function* () {
          const supervisor = yield* Supervisor;
          const ring = yield* LogRing;
          const client = yield* LlamaHttp;
          yield* startFake({ FAKE_SSE: '1', FAKE_LOAD_MS: '150' });
          const ready = yield* stateWhen((state) => state.kind === 'ready');
          assert(ready.kind === 'ready');
          const baseUrl = `http://127.0.0.1:${ready.port}`;
          yield* ring.since(0).pipe(when(Arr.some((line) => Str.includes('srv  main: cwd ')(line.text))));
          const launchSeq = yield* ring.seq;
          // A profile below -lv 4: the devices and the layers are logged, the buffer sizes are not.
          yield* pushAll([
            '[llama-webui] launch: llama-server -m other.gguf',
            'llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15683 MiB free',
            'load_tensors: offloaded 10/33 layers to GPU',
          ]);
          // No GPU from sysfs: the PCI address can only come from the logs.
          const placement = yield* buildPlacement;
          const merged = yield* placement.current.pipe(when((p) => p?.source === 'sse'));
          assert.deepInclude(merged, { source: 'sse', launchSeq, layers: { offloaded: 10, total: 33 } });
          assert.deepStrictEqual(
            Option.map(bufferOf(merged, 'CUDA0'), (b) => b.busId),
            Option.some('0000:01:00.0'),
          );

          yield* pushAll(Arr.makeBy(5, (i) => `srv  log_server_r: request ${i}`));
          const held = yield* ring.since(0);
          assert.isFalse(Arr.some(held, (line) => Str.startsWith('[llama-webui] launch:')(line.text)));

          // A sleep and a wake read the placement again, the launch line gone.
          yield* client.post(`${baseUrl}/test/sleep`).pipe(Effect.scoped);
          yield* stateWhen((state) => state.kind === 'sleeping');
          yield* placement.current.pipe(when((value) => value === null));
          yield* client.get(`${baseUrl}/slots`).pipe(Effect.scoped);
          yield* stateWhen((state) => state.kind === 'ready');
          const restored = yield* placement.current.pipe(when((value) => value !== null));
          assert.deepStrictEqual(restored, merged);

          yield* supervisor.stop;
          yield* assertGone(ready.pid);
        }),
      ),
  );
});
