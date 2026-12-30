import { shellQuote } from '@llama-webui/shared';
import {
  Array as Arr,
  Deferred,
  type Duration,
  Effect,
  Option,
  Ref,
  Schema,
  Scope,
  Stream,
  String as Str,
} from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { linesOf } from '../logs/lines.ts';
import { boundedText } from '../process/bounded.ts';
import { type Ending, endingOf } from '../process/ending.ts';
import { FORCE_KILL_AFTER, followProgram } from '../process/followed.ts';
import { endSession } from '../process/session.ts';
import { failureIn } from './cmake.ts';

/** A step of a build failed: what a person needs to know of it. */
export class StepFailed extends Schema.TaggedError<StepFailed, { readonly StepFailed: unique symbol }>()('StepFailed', {
  message: Schema.String,
}) {}

/** English output, and the progress of Ninja as `progressOf` reads it whatever the user's own setting. */
const ENV = { LC_ALL: 'C', NINJA_STATUS: '[%f/%t] ' };

const endedBy = (name: string, { code, signal }: Ending) =>
  signal === null ? `${name} exited with code ${code ?? '-'}` : `${name} was killed (${signal})`;

/**
 * Runs `<file> <args>` to its end, each batch of its lines given to `onLines`; fails with the first error it wrote when
 * it does not exit with 0. Its end, whoever wants it, ends every process it started: SIGTERM, then SIGKILL after
 * `killTimeout`.
 */
export const runLogged = Effect.fn('llamaBuild.runLogged')(function* (options: {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
  /** The program in the messages: `cmake`. */
  readonly name: string;
  readonly killTimeout: Duration.Input;
  readonly onLines: (lines: ReadonlyArray<string>) => Effect.Effect<void>;
}) {
  const { file, args, name, killTimeout, onLines } = options;
  const scope = yield* Scope.Scope;
  const written = yield* Ref.make<ReadonlyArray<string>>([]);
  const exit = yield* Deferred.make<Ending>();
  const read = <E>(bytes: Stream.Stream<Uint8Array, E>) =>
    linesOf(bytes).pipe(
      Stream.runForEachArray((lines) =>
        Effect.andThen(
          Ref.update(written, (all) => Arr.appendAll(all, lines)),
          onLines(lines),
        ),
      ),
      Effect.ignore,
    );
  yield* onLines([`$ ${shellQuote([file, ...args])}`]);
  yield* followProgram({
    command: ChildProcess.make(file, args, {
      stdin: 'ignore',
      env: ENV,
      extendEnv: true,
      // Never SIGKILL first: Ninja stops its compilers on a SIGTERM only.
      killSignal: 'SIGTERM',
      forceKillAfter: FORCE_KILL_AFTER,
    }),
    parent: scope,
    name,
    // Added after the program's own scope: it runs before it closes.
    onSpawn: ({ handle }) =>
      Effect.flatMap(Effect.context<Effect.Services<ReturnType<typeof endSession>>>(), (context) =>
        Scope.addFinalizer(scope, Effect.provideContext(endSession({ sid: handle.pid, killTimeout }), context)),
      ),
    read: ({ handle }) => Effect.all([read(handle.stdout), read(handle.stderr)], { concurrency: 2, discard: true }),
    onExit: (ended) => Deferred.succeed(exit, endingOf(ended)),
  }).pipe(Effect.mapError((error) => StepFailed.make({ message: error.message })));
  const ending = yield* Deferred.await(exit);
  if (ending.code === 0) return;
  const lines = yield* Ref.get(written);
  return yield* StepFailed.make({ message: Option.getOrElse(failureIn(lines), () => endedBy(name, ending)) });
}, Effect.scoped);

const MAX_OUTPUT = 4 * 1024 * 1024;
const ANSWER_TIMEOUT: Duration.Input = '30 seconds';

/** Checks that `<file> <arg>` answers: fails with its last words, or how it ended, when it does not exit with 0. */
export const answers = Effect.fn('llamaBuild.answers')(
  function* (options: { readonly file: string; readonly name: string; readonly arg: string }) {
    const { file, name, arg } = options;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(file, [arg], { stdin: 'ignore', killSignal: 'SIGKILL', forceKillAfter: FORCE_KILL_AFTER }),
    );
    const [, err, ended] = yield* Effect.all(
      [boundedText(handle.stdout, MAX_OUTPUT), boundedText(handle.stderr, MAX_OUTPUT), Effect.result(handle.exitCode)],
      { concurrency: 3 },
    );
    const ending = endingOf(ended);
    if (ending.code === 0) return;
    const words = Arr.last(Arr.filter(Arr.map(Str.split(err, '\n'), Str.trim), Str.isNonEmpty));
    const why = Option.match(words, { onNone: () => '', onSome: (line) => `: ${line}` });
    return yield* StepFailed.make({ message: `${endedBy(`${name} ${arg}`, ending)}${why}` });
  },
  Effect.scoped,
  (effect, { name, arg }) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: ANSWER_TIMEOUT,
        orElse: () => StepFailed.make({ message: `${name} ${arg} did not answer within 30 seconds` }),
      }),
      Effect.catchTag(['PlatformError', 'OutputTooLarge'], (error) => StepFailed.make({ message: error.message })),
    ),
);
