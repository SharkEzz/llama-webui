import { GitFailed, GitMissing } from '@llama-webui/shared';
import { Array as Arr, Duration, Effect, Option, String as Str } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { which } from '../bench/which.ts';
import { boundedText } from '../process/bounded.ts';

/** How much a git command may print: the log of 2000 commits is under 1 MiB. */
const MAX_OUTPUT = 16 * 1024 * 1024;

/** Its messages in English whatever the machine's language, and no question asked on a terminal nobody reads. */
const ENV = { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' };

/** The last line git wrote, without its `fatal: `: what a person needs of a failure. */
const lastWords = (stderr: string): Option.Option<string> =>
  Arr.last(Arr.filter(Arr.map(Str.split(stderr, '\n'), Str.trim), Str.isNonEmpty)).pipe(
    Option.map(Str.replace(/^(fatal|error): /, '')),
  );

/** What `git <args>` prints; killed with its children after `timeout`, or when the caller goes away. */
export const git = Effect.fn('llamaBuild.git')(function* (options: {
  readonly args: ReadonlyArray<string>;
  readonly timeout: Duration.Input;
  /**
   * Whether it may fetch what the clone lacks (it holds the contents of its files on demand): off, as for every read,
   * nothing is asked of GitHub behind the command.
   */
  readonly fetches?: boolean;
}) {
  const { args, timeout, fetches = false } = options;
  const found = yield* which('git');
  if (Option.isNone(found)) return yield* GitMissing.make({ message: 'git is not installed' });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(found.value, args, {
        stdin: 'ignore',
        env: { ...ENV, GIT_NO_LAZY_FETCH: fetches ? '0' : '1' },
        extendEnv: true,
        forceKillAfter: '1 second',
      }),
    );
    const [out, err, code] = yield* Effect.all(
      [boundedText(handle.stdout, MAX_OUTPUT), boundedText(handle.stderr, MAX_OUTPUT), handle.exitCode],
      { concurrency: 3 },
    );
    if (code === 0) return out;
    return yield* GitFailed.make({ message: Option.getOrElse(lastWords(err), () => `git exited with code ${code}`) });
  }).pipe(
    Effect.scoped,
    Effect.catchTag(['PlatformError', 'OutputTooLarge'], (error) =>
      Effect.fail(GitFailed.make({ message: error.message })),
    ),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(
          GitFailed.make({ message: `git did not end within ${Duration.format(Duration.fromInputUnsafe(timeout))}` }),
        ),
    }),
  );
});
