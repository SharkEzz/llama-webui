import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import type { GpuReading } from '@llama-webui/shared';
import {
  Array as Arr,
  Clock,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Schedule,
  Scope,
  String as Str,
} from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { isAlive } from '../llama/procScan.ts';
import { CLOSE_BOUND } from '../process/followed.ts';
import { stuckRelease } from '../testing/stuckRelease.ts';
import { MEASURE_ALL } from './gpu.ts';
import { makeNvidiaSmi, parseComputeApps, parseNvidiaGpuLine } from './nvidia.ts';

const MiB = 1024 ** 2;
const CARD = 'nvidia:GPU-c7eed07b-43d3-7fe3-0db0-0e51acaf7d28';
const LINE =
  '0, GPU-c7eed07b-43d3-7fe3-0db0-0e51acaf7d28, NVIDIA GeForce RTX 5070 Ti, 0, 5895, 16303, 38, 49.86, 00000000:01:00.0';

const fx = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../testdata', name));
});

/** One start of a fake program: its pid and its arguments. */
interface Call {
  readonly pid: number;
  readonly args: ReadonlyArray<string>;
}

/**
 * A folder of the test's own, removed with the scope. `script` writes an executable shell script that records each
 * of its starts (`<pid> <args>`) in `calls`, then runs `body`; `$DIR` is the folder.
 */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-nv-' });
  const file = (name: string) => path.join(dir, name);
  const write = (name: string, text: string) => fs.writeFileString(file(name), text);
  const script = Effect.fn('script')(function* (name: string, body: string) {
    yield* write(name, `#!/bin/sh\nDIR='${dir}'\necho "$$ $*" >> "$DIR/calls"\n${body}\n`);
    yield* fs.chmod(file(name), 0o755);
    return file(name);
  });
  const calls = Effect.gen(function* () {
    if (!(yield* fs.exists(file('calls')))) return [];
    const text = yield* fs.readFileString(file('calls'));
    // The shell creates the file before it writes its line: an empty file is no start yet.
    return Arr.map(Arr.filter(Str.split(Str.trim(text), '\n'), Str.isNonEmpty), (line): Call => {
      const [pid, ...args] = Str.split(line, ' ');
      return { pid: Number(pid), args };
    });
  }).pipe(Effect.orDie);
  /** Every program the test started is gone. */
  const assertAllDead = Effect.gen(function* () {
    const all = yield* calls;
    const alive = yield* Effect.filter(all, (c) => isAlive(c.pid));
    assert.deepStrictEqual(alive, []);
  });
  return { dir, file, write, script, calls, assertAllDead };
});

/** `effect` again every 20 ms until `ok` holds, 3 s at most. */
const eventually = <A, E, R>(effect: Effect.Effect<A, E, R>, ok: (a: A) => boolean) =>
  effect.pipe(Effect.repeat({ until: ok, schedule: Schedule.spaced('20 millis') }), Effect.timeout('3 seconds'));

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

/** `test` in a workspace; once the reader's scope is closed, every fake it started must be dead. */
const withFakes = <A, E>(
  test: (ws: Effect.Success<typeof workspace>) => Effect.Effect<A, E, Services | Scope.Scope>,
): Effect.Effect<void, E | Error, Services> =>
  Effect.scoped(
    Effect.gen(function* () {
      const ws = yield* workspace;
      yield* Effect.scoped(test(ws));
      yield* ws.assertAllDead;
    }),
  );

/**
 * A fake nvidia-smi: the GPU stream prints `stream`, the compute-apps query runs `apps`. `stamped <file>` prints the
 * cards of a file as read now, with the `timestamp` nvidia-smi ends each line with (in the time zone it is given). Its
 * milliseconds are cut from `%N`: the `%3N` of some versions of uutils, the `date` of Ubuntu, drops the leading zeros
 * (uutils/coreutils#15697).
 */
const fakeSmi = (ws: Effect.Success<typeof workspace>, stream: string, apps: string) =>
  ws.script(
    'nvidia-smi',
    `stamped() { at=$(date '+%Y/%m/%d %H:%M:%S.%N'); sed "s|$|, \${at%??????}|" "$DIR/$1"; }
case "$*" in
  *--query-compute-apps*) ${apps} ;;
  *) ${stream} ;;
esac`,
  );

layer(NodeServices.layer, { excludeTestServices: true })('nvidia-smi', (it) => {
  it.effect('parseNvidiaGpuLine', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(Option.getOrNull(parseNvidiaGpuLine(LINE)), {
        key: CARD,
        vendor: 'nvidia',
        name: 'NVIDIA GeForce RTX 5070 Ti',
        busId: '0000:01:00.0',
        utilPct: 0,
        vramUsedBytes: 5895 * MiB,
        vramTotalBytes: 16303 * MiB,
        tempC: 38,
        powerW: 49.86,
      });
      assert.isNull(Option.getOrThrow(parseNvidiaGpuLine(Str.replace('49.86', '[N/A]')(LINE))).powerW);
      const unknown = Option.getOrThrow(parseNvidiaGpuLine(Str.replace('5895, 16303', '[N/A], [N/A]')(LINE)));
      assert.deepStrictEqual([unknown.key, unknown.vramUsedBytes, unknown.vramTotalBytes], [CARD, 0, 0]);
      assert.isTrue(Option.isNone(parseNvidiaGpuLine('garbage')));
    }),
  );

  it.effect('parseComputeApps', () =>
    Effect.gen(function* () {
      const csv = yield* fx('nvidia-apps.csv');
      const apps = parseComputeApps(csv);
      assert.strictEqual(apps.length, 2);
      assert.deepStrictEqual(apps[0], {
        pid: 49730,
        uuid: 'GPU-c7eed07b-43d3-7fe3-0db0-0e51acaf7d28',
        usedBytes: 5875 * MiB,
      });
    }),
  );

  it.effect('NvidiaMonitor streams lines split across chunks', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const csv = yield* fx('nvidia-gpu.csv');
        yield* ws.write('a', Str.slice(0, 30)(csv));
        yield* ws.write('b', Str.slice(30, 120)(csv));
        yield* ws.write('c', Str.slice(120)(csv));
        const bin = yield* fakeSmi(
          ws,
          'cat "$DIR/a"; sleep 0.05; cat "$DIR/b"; sleep 0.05; cat "$DIR/c"; exec sleep 60',
          'exit 0',
        );
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        yield* smi.start;
        const gpus = yield* eventually(smi.gpus, (g) => g.length === 2);
        assert.strictEqual(gpus.length, 2);
        assert.strictEqual(gpus[1]?.name, 'NVIDIA GeForce RTX 5060 Ti');
      }),
    ),
  );

  it.effect('NvidiaMonitor procVram from compute apps', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const apps = yield* fx('nvidia-apps.csv');
        yield* ws.write('apps', apps);
        const bin = yield* fakeSmi(ws, 'exec sleep 60', 'cat "$DIR/apps"');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        yield* smi.refreshApps;
        const m = yield* smi.procVram(49730);
        assert.deepStrictEqual(m.get(CARD), { bytes: 5875 * MiB, upperBound: false });
        const none = yield* smi.procVram(1);
        assert.strictEqual(none.size, 0);
      }),
    ),
  );

  it.effect("compute apps with [N/A] memory keep the process on its card, counting the card's VRAM in use", () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(parseComputeApps('49730, GPU-x, [N/A]\n'), [
          { pid: 49730, uuid: 'GPU-x', usedBytes: null },
        ]);
        const csv = yield* fx('nvidia-gpu.csv');
        yield* ws.write('gpus', csv);
        yield* ws.write('apps', '49730, GPU-c7eed07b-43d3-7fe3-0db0-0e51acaf7d28, [N/A]\n');
        const bin = yield* fakeSmi(ws, 'cat "$DIR/gpus"; exec sleep 60', 'cat "$DIR/apps"');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        yield* smi.start;
        const gpus = yield* eventually(smi.gpus, (g) => g.length === 2);
        yield* smi.refreshApps;
        const card = Arr.findFirst(gpus, (g) => g.key === CARD).pipe(Option.getOrThrow);
        const m = yield* smi.procVram(49730);
        assert.deepStrictEqual(m.get(card.key), { bytes: card.vramUsedBytes, upperBound: true });
      }),
    ),
  );

  it.effect('readAt is the time of the older reading, and a compute-apps query that fails does not move it', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const [csv, apps] = yield* Effect.all([fx('nvidia-gpu.csv'), fx('nvidia-apps.csv')]);
        yield* ws.write('gpus', csv);
        yield* ws.write('apps', apps);
        // Only the first compute-apps query answers.
        const bin = yield* fakeSmi(
          ws,
          'stamped gpus; exec sleep 60',
          '[ -f "$DIR/answered" ] && exit 1; touch "$DIR/answered"; cat "$DIR/apps"',
        );
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        const asked = yield* Clock.currentTimeMillis;
        yield* smi.refreshApps;
        const answered = yield* Clock.currentTimeMillis;
        // The processes, but no card yet.
        const before = yield* smi.readAt;
        assert.strictEqual(before, 0);
        yield* Effect.sleep('50 millis');
        yield* smi.start;
        yield* eventually(smi.gpus, (g) => g.length === 2);
        const first = yield* smi.readAt;
        assert.isAtLeast(first, asked);
        assert.isAtMost(first, answered);
        yield* smi.refreshApps;
        const kept = yield* smi.readAt;
        assert.strictEqual(kept, first);
        const vram = yield* smi.procVram(49730);
        assert.isTrue(vram.has(CARD));
      }),
    ),
  );

  it.effect('readAt is when nvidia-smi read the cards, not when their lines are consumed', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const [csv, apps] = yield* Effect.all([fx('nvidia-gpu.csv'), fx('nvidia-apps.csv')]);
        yield* ws.write('first', csv);
        yield* ws.write('second', Str.replace(' 5895,', ' 5896,')(csv));
        yield* ws.write('third', Str.replace(' 5895,', ' 5897,')(csv));
        yield* ws.write('apps', apps);
        // Two cycles read while the model loads, held back and printed at once after the load; then one read after it.
        const bin = yield* fakeSmi(
          ws,
          `stamped first > "$DIR/held"; stamped second >> "$DIR/held"; sleep 0.02; touch "$DIR/read"
    until [ -f "$DIR/loaded" ]; do sleep 0.02; done; cat "$DIR/held"
    until [ -f "$DIR/later" ]; do sleep 0.02; done; stamped third; exec sleep 60`,
          'cat "$DIR/apps"',
        );
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        const vramIs = (mib: number) => (gpus: ReadonlyArray<GpuReading>) =>
          Arr.some(gpus, (g) => g.vramUsedBytes === mib * MiB);
        const launched = yield* Clock.currentTimeMillis;
        yield* smi.start;
        yield* eventually(fs.exists(ws.file('read')), (exists) => exists);
        const loadedAt = yield* Clock.currentTimeMillis;
        yield* ws.write('loaded', '');
        yield* eventually(smi.gpus, vramIs(5896));
        yield* smi.refreshApps;
        const held = yield* smi.readAt;
        assert.isAtLeast(held, launched);
        assert.isBelow(held, loadedAt);
        yield* ws.write('later', '');
        yield* eventually(smi.gpus, vramIs(5897));
        yield* smi.refreshApps;
        const after = yield* smi.readAt;
        assert.isAtLeast(after, loadedAt);
      }),
    ),
  );

  it.effect('cards without a time they were read at give no readAt', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const [csv, apps] = yield* Effect.all([fx('nvidia-gpu.csv'), fx('nvidia-apps.csv')]);
        yield* ws.write('gpus', csv);
        yield* ws.write('apps', apps);
        const bin = yield* fakeSmi(ws, 'cat "$DIR/gpus"; exec sleep 60', 'cat "$DIR/apps"');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        yield* smi.start;
        yield* eventually(smi.gpus, (g) => g.length === 2);
        yield* smi.refreshApps;
        const readAt = yield* smi.readAt;
        assert.strictEqual(readAt, 0);
      }),
    ),
  );

  it.effect('NvidiaMonitor without nvidia-smi stays empty', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const smi = yield* makeNvidiaSmi({ bin: ws.file('no-such-nvidia-smi'), intervalMs: 1000 });
        yield* smi.start;
        yield* smi.refreshApps;
        const gpus = yield* smi.gpus;
        assert.deepStrictEqual(gpus, []);
        const available = yield* smi.available;
        assert.isFalse(available);
      }),
    ),
  );

  it.effect('a compute-apps read abandoned on timeout may fail later without reaching the process', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const apps = yield* fx('nvidia-apps.csv');
        yield* ws.write('apps', apps);
        // The first query answers; the next ones print half a line and hang.
        const bin = yield* fakeSmi(
          ws,
          'exec sleep 60',
          '[ -f "$DIR/answered" ] && { printf "49730, GPU-"; exec sleep 60; }; touch "$DIR/answered"; cat "$DIR/apps"',
        );
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000, appsTimeout: '300 millis' });
        yield* smi.refreshApps;
        const unhandled: Array<unknown> = [];
        const onUnhandled = (e: unknown) => unhandled.push(e);
        yield* Effect.acquireRelease(
          Effect.sync(() => process.on('unhandledRejection', onUnhandled)),
          () => Effect.sync(() => process.off('unhandledRejection', onUnhandled)),
        );
        const exit = yield* Effect.exit(smi.refreshApps);
        assert.isTrue(Exit.isSuccess(exit));
        yield* Effect.sleep('300 millis');
        assert.deepStrictEqual(unhandled, []);
        // The mapping of the first query is kept.
        const m = yield* smi.procVram(49730);
        assert.deepStrictEqual(m.get(CARD), { bytes: 5875 * MiB, upperBound: false });
      }),
    ),
  );

  it.effect('a refreshApps call while a query runs waits for that same query', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const apps = yield* fx('nvidia-apps.csv');
        yield* ws.write('apps', apps);
        const bin = yield* fakeSmi(ws, 'exec sleep 60', 'sleep 0.3; cat "$DIR/apps"');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        const seen = smi.refreshApps.pipe(Effect.andThen(smi.procVram(49730)));
        // The second caller comes while the first query runs.
        const [first, second] = yield* Effect.all([seen, Effect.delay(seen, '100 millis')], { concurrency: 2 });
        assert.deepStrictEqual(first.get(CARD), { bytes: 5875 * MiB, upperBound: false });
        assert.deepStrictEqual(second.get(CARD), { bytes: 5875 * MiB, upperBound: false });
        const calls = yield* ws.calls;
        assert.strictEqual(calls.length, 1);
      }),
    ),
  );

  it.effect("hung nvidia-smi compute-apps query times out, is killed, and calls don't pile up", () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const bin = yield* fakeSmi(ws, 'exec sleep 60', 'exec sleep 30');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000, appsTimeout: '300 millis' });
        const [elapsed] = yield* Effect.all([smi.refreshApps, smi.refreshApps], { concurrency: 2 }).pipe(Effect.timed);
        assert.isBelow(Duration.toMillis(elapsed), 2000);
        const calls = yield* ws.calls;
        assert.strictEqual(calls.length, 1);
        yield* Effect.sleep('50 millis');
        const alive = yield* isAlive(calls[0]?.pid ?? 0);
        assert.isFalse(alive);
      }),
    ),
  );

  it.effect('a hung query and a stream killed but stuck in the kernel hold neither the caller nor the end', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const stuck = yield* stuckRelease;
        const bin = yield* fakeSmi(ws, `echo '${LINE}'; exec sleep 60`, 'exec sleep 30');
        const scope = yield* Scope.make();
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000, appsTimeout: '300 millis' }).pipe(
          Scope.provide(scope),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, stuck.spawner),
        );
        yield* smi.start;
        yield* eventually(smi.gpus, (g) => g.length === 1);
        // The query is killed on its timeout; its close does not come back.
        const [first] = yield* Effect.timed(smi.refreshApps);
        assert.isBelow(Duration.toMillis(first), 300 + 1000 + 500);
        const [elapsed] = yield* Effect.timed(Scope.close(scope, Exit.void));
        assert.isBelow(Duration.toMillis(elapsed), Duration.toMillis(CLOSE_BOUND) + 500);
        const calls = yield* ws.calls;
        assert.strictEqual(calls.length, 2);
        yield* stuck.unstick;
      }),
    ),
  );

  it.effect('configure restarts a running nvidia-smi stream at the new pace, and only then', () =>
    withFakes((ws) =>
      Effect.gen(function* () {
        const bin = yield* fakeSmi(ws, 'exec sleep 60', 'exit 0');
        const smi = yield* makeNvidiaSmi({ bin, intervalMs: 1000 });
        yield* smi.configure({ intervalMs: 500, needs: MEASURE_ALL }); // not started: nothing to restart
        yield* Effect.sleep('100 millis');
        const none = yield* ws.calls;
        assert.deepStrictEqual(none, []);
        yield* smi.start;
        yield* smi.configure({ intervalMs: 500, needs: MEASURE_ALL }); // same pace
        const first = yield* eventually(ws.calls, (c) => c.length === 1);
        yield* Effect.sleep('100 millis');
        const still = yield* ws.calls;
        assert.strictEqual(still.length, 1);
        assert.deepStrictEqual(first[0]?.args.slice(-2), ['-lms', '500']);
        yield* smi.configure({ intervalMs: 2000, needs: MEASURE_ALL });
        const both = yield* eventually(ws.calls, (c) => c.length === 2);
        const killed = yield* eventually(isAlive(first[0]?.pid ?? 0), (alive) => !alive);
        assert.isFalse(killed);
        assert.deepStrictEqual(both[1]?.args.slice(-2), ['-lms', '2000']);
      }),
    ),
  );
});
