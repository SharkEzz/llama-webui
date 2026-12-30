import { assert, layer } from '@effect/vitest';
import { Api, DEFAULT_SETTINGS, type MemoryMap, MiB, type Profile, type ServerState } from '@llama-webui/shared';
import { Array as Arr, Context, Effect, FileSystem, Layer, Option, Path, Schedule } from 'effect';
import { HttpServer } from 'effect/http';
import { HttpApiTest } from 'effect/http-api';
import { LogRing } from '../logs/LogRing.ts';
import { Placement } from '../monitor/Placement.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { type FakeTensor, writeGguf } from '../testing/gguf.ts';
import { FAKE, fakeOutside, freePort, pidAlive } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { MemoryHandlers } from './http.ts';
import { Memory } from './Memory.ts';

const makeClient = HttpApiTest.groups(Api, ['memory']);

/** The handlers on the services of the app (their file system after the empty one of `layerServices`), for the client. */
const Handlers = Layer.mergeAll(HttpServer.layerServices, MemoryHandlers.pipe(Layer.provideMerge(ServicesTest)));

/** A tensor of 1 MiB. */
const tensor = (name: string): FakeTensor => ({ name, shape: [512, 512], bytes: MiB });

/** A folder with `m.gguf`: two layers of 1 MiB, their embeddings and their output. */
const modelFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-memory-' });
  const file = path.join(dir, 'm.gguf');
  yield* Effect.promise(() =>
    writeGguf(
      file,
      {
        'general.architecture': { type: 'string', value: 'llama' },
        'general.name': { type: 'string', value: 'Tiny' },
        'llama.block_count': { type: 'u32', value: 2 },
        'llama.embedding_length': { type: 'u32', value: 512 },
        'llama.attention.head_count': { type: 'u32', value: 4 },
        'llama.context_length': { type: 'u32', value: 4096 },
      },
      Arr.map(['token_embd.weight', 'blk.0.attn_q.weight', 'blk.1.attn_q.weight', 'output.weight'], tensor),
    ),
  );
  return { dir, file };
});

/** Every 10 ms until `ok` holds, for 5 s at most. */
const when =
  <A>(ok: (a: A) => boolean) =>
  <E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: ok }), Effect.timeout('5 seconds'));

const stateWhen = (ok: (state: ServerState) => boolean) =>
  Effect.flatMap(Supervisor, (supervisor) => supervisor.state.pipe(when(ok)));

const start = Effect.fnUntraced(function* (model: string, env: Readonly<Record<string, string>> = {}) {
  const supervisor = yield* Supervisor;
  const port = yield* freePort;
  const profile: Profile = {
    id: 1,
    name: 'fake',
    model,
    args: [],
    env,
    port,
    source: 'ui',
    createdAt: 0,
    updatedAt: 0,
  };
  const command = yield* buildCommand({ profile, settings: { ...DEFAULT_SETTINGS, binary: FAKE } });
  yield* supervisor.start(command);
  yield* Effect.addFinalizer(() => supervisor.stop);
});

/** The log of its load, split from CUDA1 to CUDA0 (`-dev CUDA1,CUDA0`). */
const LOAD = [
  'llama_prepare_model_devices: using device CUDA1 (NVIDIA GeForce RTX 3070) (0000:0b:00.0) - 7551 MiB free',
  'llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15432 MiB free',
  'load_tensors: offloaded 3/3 layers to GPU',
  'load_tensors:   CPU_Mapped model buffer size =     1.00 MiB',
  'load_tensors:        CUDA0 model buffer size =     2.00 MiB',
  'load_tensors:        CUDA1 model buffer size =     1.00 MiB',
];

const groupsOf = (map: MemoryMap | null) =>
  Arr.map(map?.devices ?? [], (d) => ({
    device: d.buffer.device,
    gap: d.gapBytes,
    groups: Arr.map(d.groups, (g) => [g.layer, g.kind, g.bytes / MiB]),
  }));

layer(Handlers, { excludeTestServices: true })('MemoryApi', (it) => {
  it.effect('has no map without a server: null, and a conflict for its tensors', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const map = yield* client.memory.map();
      assert.isNull(map);
      const refused = yield* client.memory.tensors({ query: {} }).pipe(Effect.flip);
      assert.deepInclude(refused, { _tag: 'NoMemoryMap', message: 'No model is loaded' });
    }),
  );

  it.effect('maps the model of a managed server, and still does once its load left the log', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const ring = yield* LogRing;
      const { file } = yield* modelFolder;
      yield* start(file);
      yield* Effect.forEach(LOAD, ring.push, { discard: true });
      yield* stateWhen((state) => state.kind === 'ready');
      const map = yield* client.memory.map().pipe(when((m) => m !== null));
      assert.deepInclude(map, { model: 'Tiny', layers: 2, source: 'computed', estimated: false });
      assert.deepStrictEqual(groupsOf(map), [
        { device: 'Host', gap: 0, groups: [[null, 'embedding', 1]] },
        { device: 'CUDA1', gap: 0, groups: [[0, 'attention', 1]] },
        {
          device: 'CUDA0',
          gap: 0,
          groups: [
            [1, 'attention', 1],
            [null, 'output', 1],
          ],
        },
      ]);

      const layerOne = yield* client.memory.tensors({ query: { layer: 1 } });
      assert.deepStrictEqual(
        Arr.map(layerOne, (t) => [t.name, t.device, t.bytes]),
        [['blk.1.attn_q.weight', 'CUDA0', MiB]],
      );
      const outside = yield* client.memory.tensors({ query: {} });
      assert.sameMembers(
        Arr.map(outside, (t) => t.name),
        ['token_embd.weight', 'output.weight'],
      );
      const unknown = yield* client.memory.tensors({ query: { layer: 9 } });
      assert.deepStrictEqual(unknown, []);

      yield* Effect.forEach(Arr.range(1, 10_000), (i) => ring.push(`srv  log_server_r: request ${i}`), {
        discard: true,
      });
      const later = yield* client.memory.map();
      assert.deepStrictEqual(later, map);
    }).pipe(Effect.scoped),
  );

  it.effect('places the tensors by the variables of the profile too', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const ring = yield* LogRing;
      const { file } = yield* modelFolder;
      yield* start(file, { LLAMA_ARG_OVERRIDE_TENSOR: 'output\\.weight=CUDA1' });
      yield* Effect.forEach(LOAD, ring.push, { discard: true });
      yield* stateWhen((state) => state.kind === 'ready');
      const map = yield* client.memory.map().pipe(when((m) => m !== null));
      assert.deepStrictEqual(groupsOf(map), [
        { device: 'Host', gap: 0, groups: [[null, 'embedding', 1]] },
        { device: 'CUDA1', gap: 0, groups: [[null, 'output', 1]] },
        {
          device: 'CUDA0',
          gap: 0,
          groups: [
            [0, 'attention', 1],
            [1, 'attention', 1],
          ],
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect('maps a server started by hand, its model read from its command and its folder', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { dir } = yield* modelFolder;
      const port = yield* freePort;
      const outside = yield* fakeOutside({ port, env: { FAKE_SSE: '1' } });
      const procRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-proc-' });
      const proc = path.join(procRoot, String(outside.pid));
      yield* fs.makeDirectory(proc);
      yield* fs.writeFileString(path.join(proc, 'cmdline'), `llama-server\0-m\0m.gguf\0--port\0${port}\0`);
      yield* fs.symlink(dir, path.join(proc, 'cwd'));
      // The supervisor reads the pid in the same folder: `/proc` has the fake under another name.
      const context = yield* Layer.build(
        Memory.layerWith({ procRoot }).pipe(
          Layer.provideMerge(Placement.layerWith({ gpus: Effect.succeed([]) })),
          Layer.provideMerge(Supervisor.layerWith({ killTimeout: '1 second', healthPoll: '50 millis', procRoot })),
        ),
      );
      const memory = Context.get(context, Memory);
      const supervisor = Context.get(context, Supervisor);
      const detected = yield* supervisor.detectExternal(port);
      assert.isTrue(detected);
      const layout = yield* memory.current.pipe(when(Option.isSome));
      const { map } = Option.getOrThrow(layout);
      assert.deepInclude(map, { model: 'Tiny', source: 'computed' });
      // The fake reports 12 GiB on its card: what the model does not explain is told, not hidden.
      const card = Arr.findFirst(map.devices, (d) => d.buffer.device === 'CUDA0');
      assert.isAbove(Option.getOrThrow(card).gapBytes, 11 * 1024 * MiB);

      yield* Effect.sync(() => outside.child.kill('SIGKILL'));
      yield* supervisor.recheckExternal.pipe(
        Effect.andThen(supervisor.state),
        when((state) => state.kind === 'idle'),
      );
      yield* memory.current.pipe(when(Option.isNone));
      yield* Effect.sync(() => pidAlive(outside.pid)).pipe(when((alive) => !alive));
    }).pipe(Effect.scoped),
  );
});
