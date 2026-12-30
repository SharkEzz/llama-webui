import { BenchRunning, LlamaBuildRunning, QualityRunning } from '@llama-webui/shared';
import { Context, Effect, Layer, type Option, Ref, Semaphore } from 'effect';

/**
 * What holds the lock: a quality run (it holds llama-server), a build of llama.cpp (it holds the CPU), or a read of its
 * options (CMake runs, for a few seconds).
 */
type Holder = 'quality' | 'build' | 'options';

interface State {
  readonly holder: Holder | null;
  /** Whether the bench runner holds llama-server (a claim, a run, a sweep, the gate), once it registered. */
  readonly bench: Effect.Effect<boolean>;
}

/** Fails while something holds the lock. */
const free = ({ holder }: State): Effect.Effect<void, QualityRunning | LlamaBuildRunning> =>
  holder === 'quality'
    ? QualityRunning.make({ message: 'A quality benchmark is running' })
    : holder === 'build'
      ? LlamaBuildRunning.make({ message: 'llama.cpp is being compiled' })
      : holder === 'options'
        ? LlamaBuildRunning.make({ message: 'CMake is reading the options of llama.cpp' })
        : Effect.void;

/**
 * Keeps a quality run, a speed benchmark and a build of llama.cpp apart: each checks the others and takes its place in
 * one step, under one permit. The first two need llama-server for themselves, and a build uses every core: a measure
 * taken meanwhile would be wrong. The bench runner registers its `busy` when it is built and claims through `forBench`;
 * a quality run takes the lock with `takeForQuality` and gives it back with `releaseQuality`, a build with
 * `takeForBuild` and `releaseBuild`, a read of its options (CMake runs) with `takeForOptions` and `releaseOptions`. It
 * sits at the bottom of `Services`, under the three.
 */
export class ServerLock extends Context.Service<
  ServerLock,
  {
    /** The bench runner's `busy`, read by `takeForQuality` and `takeForBuild`. */
    readonly registerBench: (busy: Effect.Effect<boolean>) => Effect.Effect<void>;
    /** `claim` run under the permit; refused, without running it, while a quality run or a build holds the lock. */
    readonly forBench: <A, E, R>(
      claim: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | QualityRunning | LlamaBuildRunning, R>;
    /** The lock taken for a quality run; refused while another run or a build holds it, or the bench is busy. */
    readonly takeForQuality: Effect.Effect<void, QualityRunning | LlamaBuildRunning | BenchRunning>;
    readonly releaseQuality: Effect.Effect<void>;
    readonly qualityRunning: Effect.Effect<boolean>;
    /**
     * The lock taken for a build of llama.cpp, refused as `takeForQuality` is, but by a read of the options: the build
     * takes its place, and waits for its end by itself.
     */
    readonly takeForBuild: Effect.Effect<void, QualityRunning | LlamaBuildRunning | BenchRunning>;
    readonly releaseBuild: Effect.Effect<void>;
    /** The lock taken to read the options of llama.cpp, refused as `takeForQuality` is. */
    readonly takeForOptions: Effect.Effect<void, QualityRunning | LlamaBuildRunning | BenchRunning>;
    /** Gives it back, unless a build took it meanwhile. */
    readonly releaseOptions: Effect.Effect<void>;
    /**
     * `step` run under the permit, so that no benchmark starts meanwhile; none, without running it, while the bench is
     * busy (its runs load the model again and again: its files must not change between two of them).
     */
    readonly outsideBench: <A, E, R>(step: Effect.Effect<A, E, R>) => Effect.Effect<Option.Option<A>, E, R>;
  }
>()('@llama-webui/app/server/runtime/ServerLock') {
  static readonly layer: Layer.Layer<ServerLock> = Layer.effect(
    ServerLock,
    Effect.gen(function* () {
      const permits = yield* Semaphore.make(1);
      const serial = Semaphore.withPermits(permits, 1);
      const state = yield* Ref.make<State>({ holder: null, bench: Effect.succeed(false) });

      const registerBench = (busy: Effect.Effect<boolean>) => Ref.update(state, (s) => ({ ...s, bench: busy }));

      const forBench = <A, E, R>(
        claim: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | QualityRunning | LlamaBuildRunning, R> =>
        Ref.get(state).pipe(Effect.flatMap(free), Effect.andThen(claim), serial);

      const take = (holder: Holder) =>
        serial(
          Effect.gen(function* () {
            const s = yield* Ref.get(state);
            if (!(holder === 'build' && s.holder === 'options')) yield* free(s);
            if (yield* s.bench) return yield* BenchRunning.make({ message: 'A benchmark is running' });
            yield* Ref.update(state, (now) => ({ ...now, holder }));
          }),
        );
      /** Gives the lock back, unless something else holds it. */
      const release = (holder: Holder) => Ref.update(state, (s) => (s.holder === holder ? { ...s, holder: null } : s));

      const outsideBench = <A, E, R>(step: Effect.Effect<A, E, R>): Effect.Effect<Option.Option<A>, E, R> =>
        Ref.get(state).pipe(
          Effect.flatMap((s) => s.bench),
          Effect.flatMap((busy) => (busy ? Effect.succeedNone : Effect.asSome(step))),
          serial,
        );

      return ServerLock.of({
        registerBench,
        forBench,
        takeForQuality: take('quality').pipe(Effect.withSpan('ServerLock.takeForQuality')),
        releaseQuality: release('quality'),
        qualityRunning: Ref.get(state).pipe(Effect.map((s) => s.holder === 'quality')),
        takeForBuild: take('build').pipe(Effect.withSpan('ServerLock.takeForBuild')),
        releaseBuild: release('build'),
        takeForOptions: take('options').pipe(Effect.withSpan('ServerLock.takeForOptions')),
        releaseOptions: release('options'),
        outsideBench,
      });
    }),
  );
}
