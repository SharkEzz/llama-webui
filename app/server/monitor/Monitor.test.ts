import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { DEFAULT_SETTINGS, type Settings, Snapshot, type WsMessage } from '@llama-webui/shared';
import {
  Array as Arr,
  Cause,
  Clock,
  ConfigProvider,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Metric,
  Number as Num,
  Option,
  Path,
  Queue,
  Record as Rec,
  Ref,
  Schedule,
  Schema,
  Scope,
  Stream,
  String as Str,
  Struct,
} from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { Collectors, CollectorsNotApplied } from '../collectors/Collectors.ts';
import * as Db from '../db/Db.ts';
import { PciIds } from '../hardware/PciIds.ts';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { streamModelsSse } from '../llama/modelsSse.ts';
import { isAlive } from '../llama/procScan.ts';
import { LogRing } from '../logs/LogRing.ts';
import { DryRuns } from '../memory/DryRuns.ts';
import { CLOSE_BOUND } from '../process/followed.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { MonitorMetrics } from '../runtime/Metrics.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { FAKE, freePort, httpStub, TLS_ARGS } from '../testing/llama.ts';
import { stuckRelease } from '../testing/stuckRelease.ts';
import { WsHub } from '../ws/WsHub.ts';
import { Monitor } from './Monitor.ts';

/** No such file: the NVML library, nvidia-smi and perf are missing. */
const MISSING = '/nonexistent/llama-webui-test';

/** The snapshots the hub of the test was given to publish, in order. */
class Published extends Context.Service<Published, Queue.Queue<Snapshot>>()(
  '@llama-webui/app/server/monitor/Monitor.test/Published',
) {}

/** A hub that hands the snapshots it publishes to `Published`. */
const RecordingHub = Layer.effect(
  WsHub,
  Effect.gen(function* () {
    const published = yield* Published;
    return {
      publish: Effect.fn((message: WsMessage) =>
        message.type === 'snapshot' ? Effect.asVoid(Queue.offer(published, message.payload)) : Effect.void,
      ),
      size: Effect.succeed(0),
      attach: Effect.fn(() => Effect.void),
    };
  }),
);

/** What the monitor runs on, but the collectors: a supervisor, the repositories on a new database, the platform. */
const Base = Supervisor.layerWith({ killTimeout: '1 second', healthPoll: '50 millis' }).pipe(
  Layer.provideMerge(Layer.mergeAll(LogRing.layer, LlamaHttp.layer, DryRuns.layerNone)),
  Layer.provideMerge(Layer.mergeAll(RecordingHub, SettingsRepo.layer, ProfilesRepo.layer)),
  Layer.provideMerge(Layer.effect(Published, Queue.unbounded<Snapshot>())),
  Layer.provideMerge(Db.layerAt(':memory:')),
  Layer.provideMerge(PciIds.layer),
  Layer.provideMerge(NodeServices.layer),
);

type Services =
  | Supervisor
  | SettingsRepo
  | ProfilesRepo
  | Published
  | LlamaHttp
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
  | Scope.Scope;

interface Options {
  /** A change of the stored settings before the start, over a 250 ms interval and no NVML. */
  readonly patch?: Readonly<Record<string, unknown>>;
  /** The collectors as the monitor sees them. */
  readonly collectors?: (collectors: Collectors['Service']) => Collectors['Service'];
  /** The NVML sampler the collectors start (with `collectors.nvml` on in `patch`). */
  readonly nvmlCommand?: { readonly cmd: string; readonly args: ReadonlyArray<string> };
  /** How long the collectors wait for the sampler's `ready`. */
  readonly readyTimeout?: Duration.Input;
  /** The spawner of the collectors' programs. */
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner['Service'];
  /** How long the collectors take to be built, past their own start. */
  readonly buildDelay?: Duration.Input;
  /** How long the monitor waits for its collectors. */
  readonly collectorsWait?: Duration.Input;
  /** The wait before a model disk lookup that missed runs again (30 s). */
  readonly modelDiskRetry?: Duration.Input;
}

/** The settings of the test: every 250 ms, 30 s of history (120 points), NVML off. */
const patchOf = (options: Options) => ({
  pollIntervalMs: 250,
  historySeconds: 30,
  collectors: { nvml: false, system: true, disk: true },
  ...options.patch,
});

/** The monitor on collectors that find no program, the settings of `options` stored first. */
const monitorLayer = Effect.fnUntraced(function* (options: Options) {
  const repo = yield* SettingsRepo;
  const settings = yield* repo.patch(patchOf(options));
  const platform = yield* ChildProcessSpawner.ChildProcessSpawner;
  const found = Collectors.layerWith({
    initial: settings,
    nvmlLib: Option.some(`${MISSING}/libnvidia-ml.so.1`),
    nvidiaSmi: MISSING,
    perfBin: MISSING,
    // No AMD card: the host's own would show in the snapshots.
    drmRoot: MISSING,
    ...(options.nvmlCommand === undefined ? {} : { nvmlCommand: options.nvmlCommand }),
    ...(options.readyTimeout === undefined ? {} : { readyTimeout: options.readyTimeout }),
  }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, options.spawner ?? platform)));
  const change = options.collectors;
  const changed =
    change === undefined
      ? found
      : Layer.effect(
          Collectors,
          Collectors.use((original) => Effect.succeed(change(original))),
        ).pipe(Layer.provide(found));
  const delay = options.buildDelay;
  const collectors = delay === undefined ? changed : Effect.sleep(delay).pipe(Effect.as(changed), Layer.unwrap);
  const monitorLive = Monitor.layerWith({
    modelDiskRetry: options.modelDiskRetry ?? '30 seconds',
    appsEvery: 5,
    collectors,
    ...(options.collectorsWait === undefined ? {} : { collectorsWait: options.collectorsWait }),
  });
  return { monitorLive, settings };
});

/** `test` with a monitor on collectors that find no program, the settings of `options` stored first. */
const withMonitor = Effect.fnUntraced(
  function* <A, E>(
    options: Options,
    test: (monitor: Monitor['Service'], settings: Settings) => Effect.Effect<A, E, Services>,
  ) {
    const { monitorLive, settings } = yield* monitorLayer(options);
    const context = yield* Layer.build(monitorLive);
    return yield* test(Context.get(context, Monitor), settings);
  },
  (_) => Effect.scoped(_),
);

/** The next published snapshot, `within` at most. */
const next = (within: Duration.Input = '2 seconds') =>
  Published.use((published) => Queue.take(published)).pipe(Effect.timeout(within));

/** Drops the snapshots published so far. */
const drain = Published.use((published) => Effect.asVoid(Queue.clear(published)));

/**
 * Drops the snapshots published so far and the next one, whose tick may have begun before the call: those that follow
 * come from ticks begun after it.
 */
const drainTicks = Effect.andThen(drain, next());

/** A profile of the fake on a free port, with `env` (its `FAKE_*` variables), started by the supervisor and loaded: its pid. */
const startFakeWith = Effect.fnUntraced(function* (
  env: Readonly<Record<string, string>>,
  args: ReadonlyArray<string> = [],
) {
  const supervisor = yield* Supervisor;
  const profiles = yield* ProfilesRepo;
  const port = yield* freePort;
  const profile = yield* profiles.create({ name: 'fake', model: 'm.gguf', port, args, env });
  const settings = { ...DEFAULT_SETTINGS, binary: FAKE, host: '127.0.0.1' };
  const cmd = yield* buildCommand({ profile, settings });
  yield* supervisor.start(cmd);
  const ready = yield* supervisor.state.pipe(
    Effect.repeat({ until: (s) => s.kind === 'ready', schedule: Schedule.spaced('20 millis') }),
    Effect.timeout('5 seconds'),
  );
  return ready.kind === 'ready' ? ready.pid : -1;
});

const startFake = startFakeWith({});

/** Stops the fake: its process is gone. */
const stopFake = Effect.fnUntraced(function* (pid: number) {
  yield* Supervisor.use((supervisor) => supervisor.stop);
  const alive = yield* isAlive(pid);
  assert.isFalse(alive);
});

layer(Base, { excludeTestServices: true, buildPerTest: true })('Monitor', (it) => {
  it.effect('the first snapshot is published and served by latest', () =>
    Effect.gen(function* () {
      const pid = yield* startFake;
      yield* withMonitor({}, (monitor) =>
        Effect.gen(function* () {
          const source = yield* monitor.nvidiaSource;
          assert.strictEqual(source, 'nvidia-smi');
          const first = yield* next();
          assert.strictEqual(first.tick, 1);
          assert.strictEqual(first.health, 'ok');
          assert.lengthOf(first.slots ?? [], 1);
          assert.isNotNull(first.proc);
          assert.deepStrictEqual(first.allGpus, []);
          assert.deepStrictEqual(first.history, { intervalMs: 250, capacity: 120 });
          yield* Schema.encodeUnknownEffect(Snapshot)(first);
          const latest = yield* monitor.latest;
          assert.isAtLeast(latest?.tick ?? 0, 1);
          assert.strictEqual(latest?.health, 'ok');
          const history = yield* monitor.history;
          assert.isAtLeast(history.times.length, 1);
          assert.deepStrictEqual([history.intervalMs, history.capacity], [250, 120]);
        }),
      );
      yield* stopFake(pid);
    }),
  );

  it.effect('an idle llama-server goes to sleep under the monitor, which keeps its slots without reading them', () =>
    Effect.gen(function* () {
      // The fake sleeps 700 ms after its last request that needs the model, /slots among them: read on every tick
      // (250 ms), it would never sleep.
      const pid = yield* startFakeWith({
        FAKE_SSE: '1',
        FAKE_LOAD_MS: '50',
        FAKE_SLEEP_IDLE_MS: '700',
        FAKE_SLOTS_IDLE: '1',
      });
      yield* withMonitor({}, () =>
        Effect.gen(function* () {
          const supervisor = yield* Supervisor;
          const [first, second] = yield* Effect.all([next(), next()]);
          assert.lengthOf(first.slots ?? [], 1);
          // Read once, then kept: the context stays on screen.
          assert.deepStrictEqual(second.slots, first.slots);
          assert.isNotNull(second.kv);
          const asleep = yield* supervisor.state.pipe(
            Effect.repeat({ until: (s) => s.kind === 'sleeping', schedule: Schedule.spaced('20 millis') }),
            Effect.timeout('3 seconds'),
          );
          assert.strictEqual(asleep.kind, 'sleeping');
          // Asleep, it is left alone: still asleep four ticks later, without slots.
          yield* drainTicks;
          const later = yield* Effect.all([next(), next(), next(), next()]);
          assert.deepStrictEqual(
            Arr.map(later, (s) => (s.slots === null ? s.health : 'slots read')),
            ['ok', 'ok', 'ok', 'ok'],
          );
          const still = yield* supervisor.state;
          assert.strictEqual(still.kind, 'sleeping');
        }),
      );
      yield* stopFake(pid);
    }),
  );

  it.effect('a sleeping llama-server that is stopping is not woken by the monitor', () =>
    Effect.gen(function* () {
      // It ignores SIGTERM: `stopping` lasts the kill timeout (1 s), four ticks.
      const pid = yield* startFakeWith({
        FAKE_SSE: '1',
        FAKE_LOAD_MS: '50',
        FAKE_SLEEP_IDLE_MS: '200',
        FAKE_SLOTS_IDLE: '1',
        FAKE_IGNORE_TERM: '1',
      });
      yield* withMonitor({}, () =>
        Effect.gen(function* () {
          const supervisor = yield* Supervisor;
          const asleep = yield* supervisor.state.pipe(
            Effect.repeat({ until: (s) => s.kind === 'sleeping', schedule: Schedule.spaced('20 millis') }),
            Effect.timeout('3 seconds'),
          );
          const port = asleep.kind === 'sleeping' ? asleep.port : -1;
          // A tick begun before the sleep still has slots to give.
          yield* drainTicks;
          const stopping = yield* Effect.forkChild(supervisor.stop);
          yield* supervisor.state.pipe(
            Effect.repeat({ until: (s) => s.kind === 'stopping', schedule: Schedule.spaced('10 millis') }),
            Effect.timeout('1 second'),
          );
          yield* drain;
          const during = yield* Effect.all([next(), next()]);
          assert.deepStrictEqual(
            Arr.map(during, (s) => s.slots),
            [null, null],
          );
          // A `/slots` would have woken it: the stream would then replay `loading` or `loaded`.
          const last = yield* streamModelsSse({ port, https: false, prefix: '' }).pipe(Stream.runHead);
          assert.strictEqual(
            Option.match(last, {
              onNone: () => 'none',
              onSome: (event) => (event.event === 'status_change' ? event.status : event.event),
            }),
            'sleeping',
          );
          yield* Fiber.join(stopping);
        }),
      );
      const alive = yield* isAlive(pid);
      assert.isFalse(alive);
    }),
  );

  it.effect('the next tick comes after a llama-server that never answers', () =>
    Effect.gen(function* () {
      // Answers the first /health (the detection), then nothing.
      let answered = false;
      const silent = yield* httpStub((_req, res) => {
        if (answered) return;
        answered = true;
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      });
      const supervisor = yield* Supervisor;
      const detected = yield* supervisor.detectExternal(silent.port);
      assert.isTrue(detected);
      yield* withMonitor({}, () =>
        Effect.gen(function* () {
          const start = yield* Clock.currentTimeMillis;
          const both = yield* Effect.all([next(), next()]);
          const took = (yield* Clock.currentTimeMillis) - start;
          assert.deepStrictEqual(
            Arr.map(both, (s) => s.health),
            ['down', 'down'],
          );
          assert.isBelow(took, 2000);
        }),
      );
    }),
  );

  it.effect('configure resizes the history keeping the newest points and moves the next tick to the new interval', () =>
    withMonitor({}, (monitor) =>
      Effect.gen(function* () {
        const repo = yield* SettingsRepo;
        for (let i = 0; i < 4; i++) yield* next();
        const before = yield* monitor.history;
        assert.isAtLeast(before.times.length, 4);
        yield* repo.patch({ pollIntervalMs: 10_000 });
        yield* monitor.configure;
        const shrunk = yield* monitor.history;
        assert.deepStrictEqual([shrunk.intervalMs, shrunk.capacity, shrunk.times.length], [10_000, 3, 3]);
        // The newest points: none older than the third newest before the change.
        assert.isAtLeast(shrunk.times[0] ?? 0, before.times.at(-3) ?? Number.POSITIVE_INFINITY);
        for (const values of Rec.values(shrunk.series)) assert.lengthOf(values, 3);
        // At 10 s, no tick comes now.
        yield* Effect.sleep('300 millis');
        yield* drain;
        const t0 = yield* Clock.currentTimeMillis;
        yield* repo.patch({ pollIntervalMs: 250 });
        yield* monitor.configure;
        const after = yield* next('1 second');
        assert.isBelow((yield* Clock.currentTimeMillis) - t0, 1000);
        assert.deepStrictEqual(after.history, { intervalMs: 250, capacity: 120 });
        const grown = yield* monitor.history;
        assert.isAtLeast(grown.times.length, 4);
        assert.deepStrictEqual(Arr.take(grown.times, 3), shrunk.times);
      }),
    ),
  );

  it.effect('settings become current only once the collectors accepted them', () =>
    Effect.gen(function* () {
      const refuse = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        configure: () => Effect.fail(CollectorsNotApplied.make({ message: 'refused' })),
      });
      yield* withMonitor({ collectors: refuse }, (monitor) =>
        Effect.gen(function* () {
          yield* next();
          yield* SettingsRepo.use((repo) => repo.patch({ pollIntervalMs: 500, historySeconds: 60 }));
          const error = yield* Effect.flip(monitor.configure);
          assert.strictEqual(error._tag, 'CollectorsNotApplied');
          const history = yield* monitor.history;
          assert.deepStrictEqual([history.intervalMs, history.capacity], [250, 120]);
          yield* drain;
          const snapshot = yield* next('1 second');
          assert.deepStrictEqual(snapshot.history, { intervalMs: 250, capacity: 120 });
        }),
      );
    }),
  );

  it.effect('a model disk lookup that never ends does not hold a tick', () =>
    Effect.gen(function* () {
      const lookups = yield* Ref.make(0);
      const stuck = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        disk: Effect.map(
          collectors.disk,
          Option.map(
            Struct.assign({
              resolveModelDisk: () => Ref.update(lookups, Num.increment).pipe(Effect.andThen(Effect.never)),
            }),
          ),
        ),
      });
      const pid = yield* startFake;
      yield* withMonitor({ collectors: stuck }, () =>
        Effect.gen(function* () {
          const snapshots = yield* Effect.all([next(), next(), next()]);
          for (const s of snapshots) {
            assert.isNotNull(s.disk);
            assert.isNull(s.disk.model);
          }
          const count = yield* Ref.get(lookups);
          assert.strictEqual(count, 1);
        }),
      );
      yield* stopFake(pid);
    }),
  );

  it.effect('a profile that changes model has its new disk looked up', () =>
    Effect.gen(function* () {
      const looked = yield* Ref.make<ReadonlyArray<string>>([]);
      const recorded = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        disk: Effect.map(
          collectors.disk,
          Option.map(
            Struct.assign({
              resolveModelDisk: (file: string) =>
                Ref.update(looked, Arr.append(file)).pipe(Effect.as(Option.some('sda'))),
            }),
          ),
        ),
      });
      const first = yield* startFake;
      yield* withMonitor({ collectors: recorded }, () =>
        Effect.gen(function* () {
          yield* Effect.all([next(), next()]);
          yield* stopFake(first);
          const profiles = yield* ProfilesRepo;
          const supervisor = yield* Supervisor;
          const [profile] = yield* profiles.list;
          assert.isDefined(profile);
          const settings = { ...DEFAULT_SETTINGS, binary: FAKE, host: '127.0.0.1' };
          const cmd = yield* buildCommand({ profile: { ...profile, model: 'other.gguf' }, settings });
          yield* supervisor.start(cmd);
          yield* looked.pipe(
            Ref.get,
            Effect.repeat({ until: (files) => files.length === 2, schedule: Schedule.spaced('50 millis') }),
            Effect.timeout('5 seconds'),
          );
          const files = yield* Ref.get(looked);
          assert.deepStrictEqual(
            Arr.map(files, (f) => Arr.lastNonEmpty(Str.split(f, '/'))),
            ['m.gguf', 'other.gguf'],
          );
          yield* supervisor.stop;
        }),
      );
    }),
  );

  it.effect('a model disk lookup that missed runs again only after the retry delay (#124)', () =>
    Effect.gen(function* () {
      const lookups = yield* Ref.make<ReadonlyArray<number>>([]);
      const missing = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        disk: Effect.map(
          collectors.disk,
          Option.map(
            Struct.assign({
              resolveModelDisk: () =>
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((at) => Ref.update(lookups, Arr.append(at))),
                  Effect.andThen(Effect.succeedNone),
                ),
            }),
          ),
        ),
      });
      const pid = yield* startFake;
      // At 250 ms a tick: a miss on the first tick is tried again on the fourth (750 ms), not before.
      yield* withMonitor({ collectors: missing, modelDiskRetry: '600 millis' }, () =>
        Effect.gen(function* () {
          const snapshots = yield* Effect.forEach(Arr.range(1, 8), () => next());
          for (const s of snapshots) assert.isNull(s.disk?.model);
          const at = yield* Ref.get(lookups);
          assert.isAtLeast(at.length, 2);
          assert.isAtMost(at.length, 3);
          for (const [before, after] of Arr.zip(at, Arr.drop(at, 1))) {
            assert.isAtLeast(after - before, 600);
            // The first tick past the delay: one interval later at most, with some slack for a loaded machine.
            assert.isBelow(after - before, 600 + 250 + 250);
          }
        }),
      );
      yield* stopFake(pid);
    }),
  );

  it.effect(
    "with nvidia-smi, the VRAM per card is refreshed and awaited on a pid's first tick and once it answers, then in the background every 5th tick (#124)",
    () =>
      Effect.gen(function* () {
        /** The ticks begun so far: each tick reads the system collector once, before the cards. */
        const ticks = yield* Ref.make(0);
        /** The tick of each refresh. */
        const refreshes = yield* Ref.make<ReadonlyArray<number>>([]);
        const firstHeld = yield* Deferred.make<void>();
        const counted = (collectors: Collectors['Service']): Collectors['Service'] => ({
          ...collectors,
          system: Effect.tap(collectors.system, () => Ref.update(ticks, Num.increment)),
          nvidia: {
            ...collectors.nvidia,
            refreshApps: Effect.gen(function* () {
              const tick = yield* Ref.get(ticks);
              const all = yield* Ref.updateAndGet(refreshes, Arr.append(tick));
              // The first one waits for the test; the third, in the background, never ends.
              if (all.length === 1) yield* Deferred.await(firstHeld);
              else if (all.length === 3) return yield* Effect.never;
            }),
          },
        });
        const pid = yield* startFake;
        yield* withMonitor({ collectors: counted }, () =>
          Effect.gen(function* () {
            yield* Ref.get(refreshes).pipe(
              Effect.repeat({ until: (r) => r.length === 1, schedule: Schedule.spaced('20 millis') }),
              Effect.timeout('3 seconds'),
            );
            // The first tick waits for its refresh: two intervals later, no snapshot and no other tick.
            yield* Effect.sleep('600 millis');
            const held = yield* Published.use((published) => Queue.size(published));
            assert.strictEqual(held, 0);
            const begun = yield* Ref.get(ticks);
            assert.strictEqual(begun, 1);
            yield* Deferred.succeed(firstHeld, undefined);
            // The 5th tick's refresh never ends: the ticks come all the same.
            const snapshots = yield* Effect.forEach(Arr.range(1, 11), () => next());
            assert.deepStrictEqual(
              Arr.map(snapshots, (s) => s.tick),
              Arr.range(1, 11),
            );
            const at = yield* Ref.get(refreshes);
            // The fake answers on the first tick: read again on the next one, before its VRAM is told as settled.
            assert.deepStrictEqual(at, [1, 2, 5, 10]);
            assert.deepStrictEqual(
              Arr.map(Arr.take(snapshots, 4), (s) => s.settledPid),
              [undefined, pid, pid, pid],
            );
          }),
        );
        yield* stopFake(pid);
      }),
  );

  it.effect('a change refused before the collectors are up, then refused by them, is logged as a warning (#124)', () =>
    Effect.gen(function* () {
      const refuse = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        configure: () => Effect.fail(CollectorsNotApplied.make({ message: 'refused' })),
      });
      const warnings: Array<unknown> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === 'Warn') warnings.push(message);
      });
      yield* withMonitor({ collectors: refuse, buildDelay: '800 millis', collectorsWait: '200 millis' }, (monitor) =>
        Effect.gen(function* () {
          yield* SettingsRepo.use((repo) => repo.patch({ historySeconds: 60 }));
          const early = yield* Effect.flip(monitor.configure);
          assert.strictEqual(early.message, 'the collectors are not up yet');
          // Once up, they refuse the change: the ticks start on the settings they started with.
          const first = yield* next('3 seconds');
          assert.deepStrictEqual(first.history, { intervalMs: 250, capacity: 120 });
        }),
      ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])));
      assert.deepStrictEqual(warnings, [['the collectors could not apply the stored settings: refused']]);
    }),
  );

  it.effect('a tick that dies is logged and the next one still comes', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const dyingOnce = (collectors: Collectors['Service']): Collectors['Service'] => ({
        ...collectors,
        system: Ref.getAndUpdate(calls, Num.increment).pipe(
          Effect.flatMap((n) => (n === 0 ? Effect.die(new Error('boom')) : collectors.system)),
        ),
      });
      const errors: Array<{ readonly message: unknown; readonly cause: string }> = [];
      const logger = Logger.make(({ logLevel, message, cause }) => {
        if (logLevel === 'Error') errors.push({ message, cause: Cause.pretty(cause) });
      });
      yield* withMonitor({ collectors: dyingOnce }, () =>
        Effect.gen(function* () {
          const first = yield* next();
          assert.strictEqual(first.tick, 2);
          const second = yield* next();
          assert.strictEqual(second.tick, 3);
        }),
      ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])));
      // The first tick's death, logged once with its cause.
      assert.lengthOf(errors, 1);
      assert.deepStrictEqual(errors[0]?.message, ['monitoring tick']);
      assert.include(errors[0]?.cause ?? '', 'boom');
      // Counted as failed, and timed like the others (the third may still be measured once it published).
      assert.strictEqual((yield* Metric.value(MonitorMetrics.tickFailed)).count, 1);
      assert.isAtLeast((yield* Metric.value(MonitorMetrics.tick)).count, 2);
    }).pipe(Effect.provideService(Metric.MetricRegistry, new Map())),
  );

  it.effect("the monitor's layer is built before its collectors answer", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-monitor-' });
      const fake = path.resolve(import.meta.dirname, '../testing/fixtures/fakeNvml.ts');
      const options: Options = {
        patch: { collectors: { nvml: true, system: true, disk: true } },
        nvmlCommand: { cmd: process.execPath, args: [fake, 'slow-ready', dir] },
      };
      const startedAt = yield* Clock.currentTimeMillis;
      yield* withMonitor(options, (monitor) =>
        Effect.gen(function* () {
          // Built while the sampler has not answered (it answers 1.5 s after its start).
          const builtIn = (yield* Clock.currentTimeMillis) - startedAt;
          assert.isBelow(builtIn, 500);
          const latest = yield* monitor.latest;
          assert.isNull(latest);
          const history = yield* monitor.history;
          assert.deepStrictEqual([history.intervalMs, history.capacity, history.times], [250, 120, []]);
          // The ticks start once the collectors are up, NVML among them.
          const first = yield* next('5 seconds');
          assert.isAtLeast((yield* Clock.currentTimeMillis) - startedAt, 1500);
          assert.strictEqual(first.tick, 1);
          assert.deepStrictEqual(
            Arr.map(first.allGpus, (gpu) => gpu.key),
            ['nvidia:GPU-fake'],
          );
          const source = yield* monitor.nvidiaSource;
          assert.strictEqual(source, 'nvml');
        }),
      );
      // The end of the monitor's layer killed the sampler.
      const recorded = yield* fs.readFileString(path.join(dir, 'pids'));
      const pids = Arr.map(Arr.filter(Str.split(recorded, '\n'), Str.isNonEmpty), Number);
      assert.lengthOf(pids, 1);
      const alive = yield* Effect.filter(pids, isAlive);
      assert.deepStrictEqual(alive, []);
    }),
  );

  it.effect('configure applies the stored settings, whatever a caller saw', () =>
    withMonitor({}, (monitor) =>
      Effect.gen(function* () {
        const repo = yield* SettingsRepo;
        yield* next();
        // Two changes saved, then applied in either order: the monitor ends on the last one saved.
        yield* repo.patch({ historySeconds: 60 });
        yield* repo.patch({ historySeconds: 120 });
        yield* Effect.all([monitor.configure, monitor.configure], { concurrency: 2 });
        const history = yield* monitor.history;
        assert.deepStrictEqual([history.intervalMs, history.capacity], [250, 480]);
      }),
    ),
  );

  it.effect('collectors not up within the wait refuse a change, then apply what is stored once they are', () =>
    withMonitor({ buildDelay: '800 millis', collectorsWait: '200 millis' }, (monitor) =>
      Effect.gen(function* () {
        const repo = yield* SettingsRepo;
        yield* repo.patch({ historySeconds: 60 });
        const [elapsed, refused] = yield* monitor.configure.pipe(Effect.flip, Effect.timed);
        assert.strictEqual(refused.message, 'the collectors are not up yet');
        assert.isBelow(Duration.toMillis(elapsed), 600);
        const source = yield* monitor.nvidiaSource;
        assert.strictEqual(source, 'nvidia-smi');
        // Built 800 ms after the start: the change refused is applied before the first tick.
        const first = yield* next('3 seconds');
        assert.deepStrictEqual(first.history, { intervalMs: 250, capacity: 240 });
      }),
    ),
  );

  it.effect(
    'a sampler killed but stuck in the kernel at startup: the monitor falls back to nvidia-smi and answers',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-monitor-' });
        const fake = path.resolve(import.meta.dirname, '../testing/fixtures/fakeNvml.ts');
        const stuck = yield* stuckRelease;
        const options: Options = {
          patch: { collectors: { nvml: true, system: true, disk: true } },
          nvmlCommand: { cmd: process.execPath, args: [fake, 'silent', dir] },
          readyTimeout: '300 millis',
          spawner: stuck.spawner,
        };
        yield* withMonitor(options, (monitor) =>
          Effect.gen(function* () {
            const [elapsed, source] = yield* Effect.timed(monitor.nvidiaSource);
            assert.strictEqual(source, 'nvidia-smi');
            assert.isBelow(Duration.toMillis(elapsed), 300 + Duration.toMillis(CLOSE_BOUND) + 1000);
            const first = yield* next('3 seconds');
            assert.strictEqual(first.tick, 1);
            yield* SettingsRepo.use((repo) => repo.patch({ historySeconds: 60 }));
            yield* monitor.configure.pipe(Effect.timeout('2 seconds'));
            const history = yield* monitor.history;
            assert.strictEqual(history.capacity, 240);
          }),
        );
        const recorded = yield* fs.readFileString(path.join(dir, 'pids'));
        const pids = Arr.map(Arr.filter(Str.split(recorded, '\n'), Str.isNonEmpty), Number);
        const alive = yield* Effect.filter(pids, isAlive);
        assert.deepStrictEqual(alive, []);
        yield* stuck.unstick;
      }),
  );

  it.effect("the end of the monitor's layer returns within the bound when its sampler is stuck in the kernel", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-monitor-' });
      const fake = path.resolve(import.meta.dirname, '../testing/fixtures/fakeNvml.ts');
      const stuck = yield* stuckRelease;
      const { monitorLive } = yield* monitorLayer({
        patch: { collectors: { nvml: true, system: true, disk: true } },
        nvmlCommand: { cmd: process.execPath, args: [fake, 'ready-then-sample', dir] },
        spawner: stuck.spawner,
      });
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(monitorLive, scope);
      const source = yield* Context.get(context, Monitor).nvidiaSource;
      assert.strictEqual(source, 'nvml');
      yield* next('3 seconds');
      const [elapsed] = yield* Effect.timed(Scope.close(scope, Exit.void));
      assert.isBelow(Duration.toMillis(elapsed), Duration.toMillis(CLOSE_BOUND) + 700);
      const recorded = yield* fs.readFileString(path.join(dir, 'pids'));
      const pids = Arr.map(Arr.filter(Str.split(recorded, '\n'), Str.isNonEmpty), Number);
      assert.lengthOf(pids, 1);
      const alive = yield* Effect.filter(pids, isAlive);
      assert.deepStrictEqual(alive, []);
      yield* stuck.unstick;
    }),
  );

  it.effect('collectors that cannot start leave the monitor without snapshots, every change refused', () =>
    Effect.gen(function* () {
      const broken = Layer.effect(Collectors, Effect.die('no collectors here'));
      const context = yield* Layer.build(
        Monitor.layerWith({ modelDiskRetry: '30 seconds', appsEvery: 5, collectors: broken }),
      );
      const monitor = Context.get(context, Monitor);
      const refused = yield* Effect.flip(monitor.configure);
      assert.strictEqual(refused._tag, 'CollectorsNotApplied');
      const source = yield* monitor.nvidiaSource;
      const system = yield* monitor.nvmlSystem;
      assert.strictEqual(source, 'nvidia-smi');
      assert.isNull(system);
      yield* Effect.sleep('300 millis');
      const latest = yield* monitor.latest;
      assert.isNull(latest);
      const published = yield* Published;
      const size = yield* Queue.size(published);
      assert.strictEqual(size, 0);
    }),
  );

  it.effect('the stub answers an empty history and no snapshot', () =>
    Effect.gen(function* () {
      const stub = Monitor.layer.pipe(
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { LLAMA_WEBUI_TEST_MONITOR: 'stub' } }))),
      );
      const context = yield* Layer.build(stub);
      const monitor = Context.get(context, Monitor);
      const latest = yield* monitor.latest;
      const history = yield* monitor.history;
      const system = yield* monitor.nvmlSystem;
      const source = yield* monitor.nvidiaSource;
      assert.isNull(latest);
      assert.deepStrictEqual(history, { intervalMs: 1000, capacity: 0, at: 0, times: [], series: {} });
      assert.strictEqual(source, 'nvml');
      assert.isNull(system);
      yield* monitor.configure;
      yield* Effect.sleep('300 millis');
      const published = yield* Published;
      const size = yield* Queue.size(published);
      assert.strictEqual(size, 0);
    }),
  );

  it.effect('a llama-server with an API key gives its slots and its metrics (#236)', () =>
    Effect.gen(function* () {
      const pid = yield* startFakeWith({ LLAMA_API_KEY: 'k-profile' });
      yield* withMonitor({}, () =>
        Effect.gen(function* () {
          const first = yield* next();
          assert.strictEqual(first.health, 'ok');
          assert.lengthOf(first.slots ?? [], 1);
          assert.isNotNull(first.kv);
        }),
      );
      yield* stopFake(pid);
    }),
  );

  it.effect('a llama-server with a self-signed certificate gives its slots and its metrics (#238)', () =>
    Effect.gen(function* () {
      const pid = yield* startFakeWith({}, TLS_ARGS);
      yield* withMonitor({}, () =>
        Effect.gen(function* () {
          const first = yield* next();
          assert.strictEqual(first.health, 'ok');
          assert.lengthOf(first.slots ?? [], 1);
          assert.isNotNull(first.kv);
        }),
      );
      yield* stopFake(pid);
    }),
  );
});
