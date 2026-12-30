import { assert, describe, it } from '@effect/vitest';
import { Array as Arr, Deferred, Effect, Exit, Fiber, Layer, Number as Num, Option, Order, Ref } from 'effect';
import { ServerLock } from './ServerLock.ts';

/** `test` with a lock of its own. */
const fresh = <A, E>(test: Effect.Effect<A, E, ServerLock>) =>
  Layer.build(ServerLock.layer).pipe(
    Effect.flatMap((context) => Effect.provideContext(test, context)),
    Effect.scoped,
  );

/** `success`, or the tag of the error an exit failed with. */
const tagOf = (exit: Exit.Exit<void, { readonly _tag: string }>) =>
  Exit.isSuccess(exit)
    ? 'success'
    : Exit.findErrorOption(exit).pipe(Option.match({ onNone: () => 'defect', onSome: (error) => error._tag }));

describe('ServerLock', () => {
  it.effect('a second quality run is refused while the first holds the lock, and allowed once it is released', () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const before = yield* lock.qualityRunning;
        yield* lock.takeForQuality;
        const held = yield* lock.qualityRunning;
        const refused = yield* Effect.flip(lock.takeForQuality);
        assert.deepStrictEqual([refused._tag, refused.message], ['QualityRunning', 'A quality benchmark is running']);
        yield* lock.releaseQuality;
        const after = yield* lock.qualityRunning;
        assert.deepStrictEqual([before, held, after], [false, true, false]);
        yield* lock.takeForQuality;
      }),
    ),
  );

  it.effect('a quality run is refused while the registered bench is busy', () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const busy = yield* Ref.make(true);
        yield* lock.registerBench(Ref.get(busy));
        const refused = yield* Effect.flip(lock.takeForQuality);
        assert.deepStrictEqual([refused._tag, refused.message], ['BenchRunning', 'A benchmark is running']);
        const refusedHeld = yield* lock.qualityRunning;
        yield* Ref.set(busy, false);
        yield* lock.takeForQuality;
        const held = yield* lock.qualityRunning;
        assert.deepStrictEqual([refusedHeld, held], [false, true]);
      }),
    ),
  );

  it.effect("the bench's claim is refused without running while a quality run holds the lock", () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const ran = yield* Ref.make(0);
        const claim = Ref.updateAndGet(ran, Num.increment);
        yield* lock.takeForQuality;
        const refused = yield* Effect.flip(lock.forBench(claim));
        assert.deepStrictEqual([refused._tag, refused.message], ['QualityRunning', 'A quality benchmark is running']);
        const runs = yield* Ref.get(ran);
        assert.strictEqual(runs, 0);
        yield* lock.releaseQuality;
        const claimed = yield* lock.forBench(claim);
        assert.strictEqual(claimed, 1);
      }),
    ),
  );

  it.effect('a build of llama.cpp excludes the quality runs and the bench, and is refused by them (#253)', () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const busy = yield* Ref.make(false);
        yield* lock.registerBench(Ref.get(busy));
        yield* lock.takeForBuild;
        const quality = yield* lock.qualityRunning;
        assert.isFalse(quality);
        const during = [
          yield* Effect.flip(lock.takeForQuality),
          yield* Effect.flip(lock.forBench(Effect.void)),
          yield* Effect.flip(lock.takeForBuild),
        ];
        assert.deepStrictEqual(
          Arr.map(during, ({ _tag }) => _tag),
          ['LlamaBuildRunning', 'LlamaBuildRunning', 'LlamaBuildRunning'],
        );
        // The end of a quality run does not give back what a build holds.
        yield* lock.releaseQuality;
        const still = yield* Effect.flip(lock.takeForQuality);
        assert.strictEqual(still._tag, 'LlamaBuildRunning');
        yield* lock.releaseBuild;
        yield* lock.takeForQuality;
        const held = yield* Effect.flip(lock.takeForBuild);
        assert.strictEqual(held._tag, 'QualityRunning');
        yield* lock.releaseQuality;
        yield* Ref.set(busy, true);
        const bench = yield* Effect.flip(lock.takeForBuild);
        assert.strictEqual(bench._tag, 'BenchRunning');
      }),
    ),
  );

  it.effect('a read of the options is excluded with the benchmarks, and gives its place to a build', () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const busy = yield* Ref.make(false);
        yield* lock.registerBench(Ref.get(busy));
        yield* lock.takeForOptions;
        const during = [yield* Effect.flip(lock.takeForQuality), yield* Effect.flip(lock.forBench(Effect.void))];
        assert.deepStrictEqual(
          Arr.map(during, ({ message }) => message),
          Arr.replicate('CMake is reading the options of llama.cpp', 2),
        );
        yield* lock.takeForBuild;
        // Its end does not give back what the build took.
        yield* lock.releaseOptions;
        const build = yield* Effect.flip(lock.takeForOptions);
        assert.strictEqual(build.message, 'llama.cpp is being compiled');
        yield* lock.releaseBuild;
        yield* lock.takeForQuality;
        const quality = yield* Effect.flip(lock.takeForOptions);
        assert.strictEqual(quality._tag, 'QualityRunning');
        yield* lock.releaseQuality;
        yield* Ref.set(busy, true);
        const bench = yield* Effect.flip(lock.takeForOptions);
        assert.strictEqual(bench._tag, 'BenchRunning');
      }),
    ),
  );

  it.effect("the bench's claim keeps its own failure", () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const failed = yield* Effect.flip(lock.forBench(Effect.fail('taken' as const)));
        assert.strictEqual(failed, 'taken');
      }),
    ),
  );

  it.effect('two quality runs taken at once: exactly one gets the lock', () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        // The bench's check yields: without the one permit, both takes would read the flag unset, then both set it.
        yield* lock.registerBench(Effect.yieldNow.pipe(Effect.as(false)));
        const a = yield* Effect.forkChild(lock.takeForQuality.pipe(Effect.exit));
        const b = yield* Effect.forkChild(lock.takeForQuality.pipe(Effect.exit));
        const exits = [yield* Fiber.join(a), yield* Fiber.join(b)];
        const tags = Arr.sort(Arr.map(exits, tagOf), Order.String);
        assert.deepStrictEqual(tags, ['QualityRunning', 'success']);
      }),
    ),
  );

  it.effect("a quality run asked while the bench's claim is under way sees the bench it took", () =>
    fresh(
      Effect.gen(function* () {
        const lock = yield* ServerLock;
        const busy = yield* Ref.make(false);
        yield* lock.registerBench(Ref.get(busy));
        const entered = yield* Deferred.make<void>();
        const go = yield* Deferred.make<void>();
        // The claim checks, then (a step later) marks the bench busy: without the one permit, the quality run asked
        // between the two would find the bench free.
        const claim = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(go)),
          Effect.andThen(Ref.set(busy, true)),
        );
        const bench = yield* Effect.forkChild(lock.forBench(claim));
        yield* Deferred.await(entered);
        const quality = yield* Effect.forkChild(lock.takeForQuality.pipe(Effect.exit));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(go, undefined);
        yield* Fiber.join(bench);
        const exit = yield* Fiber.join(quality);
        const held = yield* lock.qualityRunning;
        assert.deepStrictEqual([tagOf(exit), held], ['BenchRunning', false]);
      }),
    ),
  );
});
