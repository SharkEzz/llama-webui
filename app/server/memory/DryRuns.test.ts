import { NodeServices } from '@effect/platform-node';
import { assert, describe, it } from '@effect/vitest';
import {
  Array as Arr,
  type Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  type Scope,
  String as Str,
} from 'effect';
import { GgufReader } from '../models/GgufReader.ts';
import type { BuiltCommand } from '../supervisor/command.ts';
import { DryRuns } from './DryRuns.ts';

type Services = DryRuns | FileSystem.FileSystem | Path.Path | Scope.Scope;

/** `test` on dry runs of its own, given up after `timeout`. */
const fresh = <A, E>(test: Effect.Effect<A, E, Services>, timeout: Duration.Input = '10 seconds') =>
  Layer.build(
    DryRuns.layerWith({ timeout }).pipe(Layer.provideMerge(GgufReader.layer), Layer.provideMerge(NodeServices.layer)),
  ).pipe(
    Effect.flatMap((context) => Effect.provideContext(test, context)),
    Effect.scoped,
  );

/**
 * A folder with a model file and a `llama-fit-params` that counts its runs, saves its arguments and variables, then does
 * `body` (`$DATA`: the real outputs of `testdata/`).
 */
const workspace = Effect.fnUntraced(function* (body = 'cat "$DATA/llama-fit-params-dry-run.txt" >&2') {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-dry-run-' });
  const data = path.resolve(import.meta.dirname, '../../../testdata');
  const file = path.join(dir, 'llama-fit-params');
  yield* fs.writeFileString(
    file,
    `#!/bin/sh
DIR='${dir}'
DATA='${data}'
if [ "$1" = --help ]; then exec cat "$DATA/llama-fit-params-help.txt"; fi
echo run >> "$DIR/runs"
echo "$@" > "$DIR/args"
echo "$GGML_SCHED_DEBUG,$A,$LLAMA_ARG_LOG_FILE" > "$DIR/env"
${body}
`,
  );
  yield* fs.chmod(file, 0o755);
  yield* fs.writeFileString(path.join(dir, 'm.gguf'), 'model');
  const text = (name: string) =>
    fs.readFileString(path.join(dir, name)).pipe(
      Effect.map(Str.trim),
      Effect.orElseSucceed(() => ''),
    );
  const command = (args: ReadonlyArray<string> = [], binary = 'llama-server'): BuiltCommand => ({
    argv: ['setpriv', '--pdeathsig', 'KILL', '--', path.join(dir, binary), '-m', 'm.gguf', ...args],
    display: '',
    cwd: dir,
    env: { A: '1', LLAMA_ARG_LOG_FILE: path.join(dir, 'server.log') },
    p2p: false,
    apiKey: null,
    https: false,
    host: '127.0.0.1',
    port: 8081,
    profileName: 'p',
    profileId: 1,
  });
  /** The tool ran `n` times. */
  const assertRuns = (n: number) =>
    Effect.map(text('runs'), (t) => assert.strictEqual(t === '' ? 0 : Str.split(t, '\n').length, n));
  return { dir, fs, path, text, command, assertRuns };
});

/** Whether a dry run of `command` was read. */
const has = (command: BuiltCommand) => Effect.map(prepared(command), Option.isSome);

const prepared = Effect.fnUntraced(function* (command: BuiltCommand) {
  const dryRuns = yield* DryRuns;
  yield* dryRuns.prepare(command);
  return yield* dryRuns.of(command);
});

describe('DryRuns', () => {
  it.live('reads the first graph of the model a command launches, from the arguments the tool knows', () =>
    fresh(
      Effect.gen(function* () {
        const { command, text } = yield* workspace();
        const dryRun = yield* prepared(command(['-c', '4096', '--port', '8081', '--metrics']));
        assert.strictEqual(Option.getOrThrow(dryRun).caches.length, 4);
        const args = yield* text('args');
        assert.strictEqual(args, '-m m.gguf -c 4096 --offline --no-log-prefix --no-log-timestamps -lv 5');
        // The variables of the profile, but not the log file of its server.
        const env = yield* text('env');
        assert.strictEqual(env, '2,1,');
      }),
    ),
  );

  it.live('runs once per model file, arguments and build', () =>
    fresh(
      Effect.gen(function* () {
        const { command, dir, fs, path, assertRuns } = yield* workspace();
        yield* prepared(command());
        const again = yield* prepared(command());
        assert.isTrue(Option.isSome(again));
        yield* assertRuns(1);
        yield* prepared(command(['-c', '4096']));
        yield* assertRuns(2);
        yield* fs.writeFileString(path.join(dir, 'm.gguf'), 'another model');
        yield* prepared(command());
        yield* assertRuns(3);
      }),
    ),
  );

  it.live('answers for the last command only', () =>
    fresh(
      Effect.gen(function* () {
        const { command } = yield* workspace();
        const dryRuns = yield* DryRuns;
        const [first, second] = [command(), command(['-c', '4096'])];
        yield* dryRuns.prepare(first);
        yield* dryRuns.prepare(second);
        const read = yield* Effect.all([dryRuns.of(first), dryRuns.of(second)]);
        assert.deepStrictEqual(Arr.map(read, Option.isSome), [false, true]);
      }),
    ),
  );

  it.live('has none, without failing, when the tool is missing or refuses the model; a failure is not kept', () =>
    fresh(
      Effect.gen(function* () {
        const { command, assertRuns } = yield* workspace('echo "error: failed to load model" >&2; exit 1');
        const none1 = yield* has(command([], 'elsewhere/llama-server'));
        assert.isFalse(none1);
        const none2 = yield* has(command([], 'my-server'));
        assert.isFalse(none2);
        yield* assertRuns(0);
        const none3 = yield* has(command());
        assert.isFalse(none3);
        const none4 = yield* has(command());
        assert.isFalse(none4);
        yield* assertRuns(2);
      }),
    ),
  );

  it.live('kills the tool as soon as the graph is read, and when it takes too long', () =>
    Effect.gen(function* () {
      const alive = Effect.fnUntraced(function* (pid: string) {
        const fs = yield* FileSystem.FileSystem;
        return yield* fs.exists(`/proc/${pid}`);
      });
      const readThenGone = Effect.fnUntraced(function* (body: string) {
        const { command, text } = yield* workspace(`echo $$ > "$DIR/pid"; ${body}; exec sleep 30`);
        const dryRun = yield* prepared(command());
        const pid = yield* text('pid');
        assert.isTrue(Arr.length(Str.split(pid, '\n')) === 1 && pid !== '');
        const isRunning = yield* alive(pid);
        assert.isFalse(isRunning);
        return Option.isSome(dryRun);
      });
      const early = yield* fresh(readThenGone('cat "$DATA/llama-fit-params-dry-run.txt" >&2'));
      assert.isTrue(early);
      const late = yield* fresh(readThenGone('true'), '700 millis');
      assert.isFalse(late);
    }),
  );
});
