import { BenchRunning, QualityRunning } from '@llama-webui/shared';
import { Context, Effect, Layer, type Option, Ref, Semaphore } from 'effect';

interface State {
  /** A quality run holds llama-server. */
  readonly quality: boolean;
  /** Whether the bench runner holds llama-server (a claim, a run, a sweep, the gate), once it registered. */
  readonly bench: Effect.Effect<boolean>;
}

const qualityRunning = () => QualityRunning.make({ message: 'A quality benchmark is running' });

/**
 * Keeps a quality run and a speed benchmark apart: each checks the other and takes its place in one step, under one
 * permit. The bench runner registers its `busy` when it is built and claims through `forBench`; a quality run takes
 * the lock with `takeForQuality` and gives it back with `releaseQuality`. It sits at the bottom of `Services`, under
 * both runners.
 */
export class ServerLock extends Context.Service<
  ServerLock,
  {
    /** The bench runner's `busy`, read by `takeForQuality`. */
    readonly registerBench: (busy: Effect.Effect<boolean>) => Effect.Effect<void>;
    /** `claim` run under the permit, or `QualityRunning` without running it while a quality run holds the lock. */
    readonly forBench: <A, E, R>(claim: Effect.Effect<A, E, R>) => Effect.Effect<A, E | QualityRunning, R>;
    /** The lock taken for a quality run, or `QualityRunning` (one already holds it) or `BenchRunning` (the bench busy). */
    readonly takeForQuality: Effect.Effect<void, QualityRunning | BenchRunning>;
    readonly releaseQuality: Effect.Effect<void>;
    readonly qualityRunning: Effect.Effect<boolean>;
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
      const state = yield* Ref.make<State>({ quality: false, bench: Effect.succeed(false) });

      const registerBench = (busy: Effect.Effect<boolean>) => Ref.update(state, (s) => ({ ...s, bench: busy }));

      const forBench = <A, E, R>(claim: Effect.Effect<A, E, R>): Effect.Effect<A, E | QualityRunning, R> =>
        Ref.get(state).pipe(
          Effect.flatMap((s) => (s.quality ? Effect.fail<E | QualityRunning>(qualityRunning()) : claim)),
          serial,
        );

      const takeForQuality = serial(
        Effect.gen(function* () {
          const s = yield* Ref.get(state);
          if (s.quality) return yield* qualityRunning();
          if (yield* s.bench) return yield* BenchRunning.make({ message: 'A benchmark is running' });
          yield* Ref.update(state, (now) => ({ ...now, quality: true }));
        }),
      ).pipe(Effect.withSpan('ServerLock.takeForQuality'));

      const releaseQuality = Ref.update(state, (s) => ({ ...s, quality: false }));

      const isQualityRunning = Ref.get(state).pipe(Effect.map((s) => s.quality));

      const outsideBench = <A, E, R>(step: Effect.Effect<A, E, R>): Effect.Effect<Option.Option<A>, E, R> =>
        Ref.get(state).pipe(
          Effect.flatMap((s) => s.bench),
          Effect.flatMap((busy) => (busy ? Effect.succeedNone : Effect.asSome(step))),
          serial,
        );

      return ServerLock.of({
        registerBench,
        forBench,
        takeForQuality,
        releaseQuality,
        qualityRunning: isQualityRunning,
        outsideBench,
      });
    }),
  );
}
