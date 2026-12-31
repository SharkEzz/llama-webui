import { NodeServices } from '@effect/platform-node';
import { assert, describe, it } from '@effect/vitest';
import { Array as Arr, Duration, Effect, FileSystem, Layer, Option, Path, type Scope, String as Str } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { GgufReader } from '../models/GgufReader.ts';
import type { BuiltCommand } from '../supervisor/command.ts';
import { stuckRelease } from '../testing/stuckRelease.ts';
import { DryRuns } from './DryRuns.ts';

type Services = DryRuns | FileSystem.FileSystem | Path.Path | Scope.Scope;

/** `test` on dry runs of its own, given up after `timeout`. */
const fresh = <A, E>(test: Effect.Effect<A, E, Services>, timeout: Duration.Input = '10 seconds') =>
  Layer.build(
    DryRuns.layerWith({ timeout, stuckTimeout: '300 millis' }).pipe(
      Layer.provideMerge(GgufReader.layer),
      Layer.provideMerge(NodeServices.layer),
    ),
  ).pipe(
    Effect.flatMap((context) => Effect.provideContext(test, context)),
    Effect.scoped,
  );

/**
 * A folder with a model file and a `llama-fit-params` that counts its runs, saves its arguments and variables, then does
 * `body` (`$DATA`: the real outputs of `testdata/`).
 */
const workspace = Effect.fnUntraced(function* (
  body = 'cat "$DATA/llama-fit-params-dry-run.txt" >&2',
  help = 'exec cat "$DATA/llama-fit-params-help.txt"',
) {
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
if [ "$1" = --help ]; then echo help >> "$DIR/helps"; ${help}; fi
echo run >> "$DIR/runs"
echo "$@" > "$DIR/args"
echo "$GGML_SCHED_DEBUG,$A,$LLAMA_ARG_LOG_FILE$LLAMA_ARG_LOG_COLORS$LLAMA_ARG_FIT_ESTIMATE" > "$DIR/env"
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
    modelPath: path.join(dir, 'm.gguf'),
    env: {
      A: '1',
      LLAMA_ARG_LOG_FILE: path.join(dir, 'server.log'),
      LLAMA_ARG_LOG_COLORS: 'on',
      LLAMA_ARG_FIT_ESTIMATE: 'on',
    },
    p2p: false,
    apiKey: null,
    https: false,
    prefix: '',
    host: '127.0.0.1',
    port: 8081,
    profileName: 'p',
    profileId: 1,
    profileUpdatedAt: 0,
  });
  const assertLines = (name: string, n: number) =>
    Effect.map(text(name), (t) => assert.strictEqual(t === '' ? 0 : Str.split(t, '\n').length, n));
  /** The tool ran `n` times, `--help` apart. */
  const assertRuns = (n: number) => assertLines('runs', n);
  /** Its `--help` ran `n` times. */
  const assertHelps = (n: number) => assertLines('helps', n);
  return { dir, fs, path, text, command, assertRuns, assertHelps };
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
        assert.strictEqual(
          args,
          '-m m.gguf -c 4096 --offline --no-log-jsonl --no-log-prefix --no-log-timestamps -lv 5',
        );
        // The variables of the profile, but not those that change what the tool prints, or where.
        const env = yield* text('env');
        assert.strictEqual(env, '2,1,');
      }),
    ),
  );

  it.live('runs once per model file, arguments and build', () =>
    fresh(
      Effect.gen(function* () {
        const { command, dir, fs, path, assertRuns, assertHelps } = yield* workspace();
        yield* prepared(command());
        const again = yield* prepared(command());
        assert.isTrue(Option.isSome(again));
        yield* assertRuns(1);
        yield* prepared(command(['-c', '4096']));
        yield* assertRuns(2);
        yield* fs.writeFileString(path.join(dir, 'm.gguf'), 'another model');
        yield* prepared(command());
        yield* assertRuns(3);
        yield* assertHelps(1);
      }),
    ),
  );

  it.live('does not trust, nor keep, the flags of a --help that fails', () =>
    fresh(
      Effect.gen(function* () {
        const { command, assertRuns, assertHelps } = yield* workspace(
          undefined,
          'cat "$DATA/llama-fit-params-help.txt"; exit 3',
        );
        const first = yield* has(command());
        const second = yield* has(command());
        assert.deepStrictEqual([first, second], [false, false]);
        yield* assertHelps(2);
        yield* assertRuns(0);
      }),
    ),
  );

  it.live('finds the tool beside a llama-server named from the folder of the command', () =>
    fresh(
      Effect.gen(function* () {
        const { command, assertRuns } = yield* workspace();
        const relative = yield* has({ ...command(), argv: ['./llama-server', '-m', 'm.gguf'] });
        assert.isTrue(relative);
        yield* assertRuns(1);
      }),
    ),
  );

  /** `test` on a tool that does not end once killed, until `unstick`. */
  const withStuckTool = Effect.fnUntraced(function* <A, E>(
    stuckTimeout: Duration.Input,
    test: (unstick: Effect.Effect<void>) => Effect.Effect<A, E, Services>,
  ) {
    const platform = yield* Layer.build(NodeServices.layer);
    const stuck = yield* stuckRelease.pipe(Effect.provideContext(platform));
    const context = yield* Layer.build(
      DryRuns.layerWith({ timeout: '10 seconds', stuckTimeout }).pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, stuck.spawner)),
        Layer.provideMerge(GgufReader.layer),
        Layer.provideMerge(Layer.succeedContext(platform)),
      ),
    );
    return yield* test(stuck.unstick).pipe(Effect.provideContext(context), Effect.ensuring(stuck.unstick));
  }, Effect.scoped);

  it.live('a tool stuck past its kill: the launch goes on after a while, and none runs beside it', () =>
    withStuckTool('300 millis', (unstick) =>
      Effect.gen(function* () {
        const { command, assertRuns } = yield* workspace();
        // Its `--help` already does not end: the dry run itself is not started.
        const [elapsed, first] = yield* Effect.timed(has(command()));
        assert.isFalse(first);
        assert.isAtLeast(Duration.toMillis(elapsed), 1200);
        assert.isBelow(Duration.toMillis(elapsed), 3000);
        yield* assertRuns(0);
        const second = yield* has(command());
        assert.isFalse(second);
        yield* assertRuns(0);
        yield* unstick;
        const third = yield* has(command());
        assert.isTrue(third);
        yield* assertRuns(1);
      }),
    ),
  );

  it.live('the wait for a stuck tool ends with the tool, or when llama-webui stops', () =>
    withStuckTool('30 seconds', (unstick) =>
      Effect.gen(function* () {
        const { command } = yield* workspace();
        const dryRuns = yield* DryRuns;
        const [stopped, left] = yield* Effect.timed(
          dryRuns.prepare(command()).pipe(Effect.timeoutOption('1500 millis')),
        );
        assert.isTrue(Option.isNone(left));
        assert.isBelow(Duration.toMillis(stopped), 3000);
        const waiting = dryRuns.prepare(command()).pipe(Effect.timeoutOption('10 seconds'));
        const [ended] = yield* Effect.all([waiting, Effect.delay(unstick, '200 millis')], { concurrency: 2 });
        assert.isTrue(Option.isSome(ended));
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
