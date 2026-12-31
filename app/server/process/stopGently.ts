import { Duration, Effect, Option } from 'effect';
import type { Followed } from './followed.ts';

/**
 * Stops a followed program that a person asked to stop: SIGTERM, then, `killTimeout` later, `onSigkill` (given the line
 * that says so) and SIGKILL; done once its exit was handled.
 */
export const stopGently = Effect.fn('process.stopGently')(function* (options: {
  readonly program: Followed;
  readonly killTimeout: Duration.Input;
  readonly onSigkill: (text: string) => Effect.Effect<void>;
}) {
  const { handle } = options.program;
  const killTimeout = Duration.fromInputUnsafe(options.killTimeout);
  // The wait is made interruptible for the timeout to end it, in a finalizer too.
  const stopped = yield* handle
    .kill({ killSignal: 'SIGTERM' })
    .pipe(Effect.ignore, Effect.interruptible, Effect.timeoutOption(killTimeout));
  if (Option.isNone(stopped)) {
    yield* options.onSigkill(`not stopped after ${Duration.toMillis(killTimeout)} ms, SIGKILL`);
    yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore);
  }
  yield* options.program.ended;
});
