import { MiB } from '@llama-webui/shared';
import { Effect, Schema } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { boundedText } from './bounded.ts';

/** How long a `--help` may run, and how much it may print (llama-server's, the longest, is under 100 KiB). */
const HELP_TIMEOUT = '5 seconds';
const MAX_HELP = MiB;

/** A `--help` that ended with an error: what it printed is not trusted. */
export class HelpFailed extends Schema.TaggedError<HelpFailed, { readonly HelpFailed: unique symbol }>()('HelpFailed', {
  message: Schema.String,
}) {}

/** What a program spawned with `--help` prints, once it exited with code 0. */
export const helpOf = Effect.fnUntraced(function* ({
  stdout,
  exitCode,
}: Pick<ChildProcessSpawner.ChildProcessHandle, 'stdout' | 'exitCode'>) {
  const [text, code] = yield* Effect.all([boundedText(stdout, MAX_HELP), exitCode], { concurrency: 2 });
  return code === 0 ? text : yield* HelpFailed.make({ message: `--help exited with code ${code}` });
});

/** The text of `<binary> --help`, killed when it runs for too long. */
export const readHelp = Effect.fn('process.readHelp')(
  function* (binary: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const options = { stdin: 'ignore', stderr: 'ignore', forceKillAfter: '1 second' } as const;
    const handle = yield* spawner.spawn(ChildProcess.make(binary, ['--help'], options));
    return yield* helpOf(handle);
  },
  Effect.scoped,
  Effect.timeout(HELP_TIMEOUT),
);
