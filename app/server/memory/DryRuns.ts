import {
  catalogOfHelp,
  DRY_RUN_ENV,
  type DryRun,
  dryRunArgs,
  dryRunReader,
  fitParamsBinary,
} from '@llama-webui/shared';
import {
  Cache,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Scope,
  Stream,
  String as Str,
} from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { which } from '../bench/which.ts';
import { GgufReader, stampOf } from '../models/GgufReader.ts';
import { boundedText } from '../process/bounded.ts';
import { closeWithin } from '../process/followed.ts';
import { cacheLoad, cacheLookup } from '../runtime/Metrics.ts';
import type { BuiltCommand } from '../supervisor/command.ts';
import { modelOfArgs, serverCommand } from './serverArgs.ts';

/** The dry runs kept: a profile started again does not run it again. */
const CAPACITY = 32;
const TOOL = 'llama-fit-params';
const MAX_HELP = 1024 * 1024;
/**
 * Variables of the server the dry run does not get: the file it logs to, the colors of its log, which hide its lines from
 * the reader, and `--fit-print`, which prints something else.
 */
const HIDDEN = {
  LLAMA_ARG_LOG_FILE: undefined,
  LLAMA_ARG_LOG_COLORS: undefined,
  LLAMA_ARG_FIT_ESTIMATE: undefined,
} as const;

/** Why there is no dry run, for the log. */
class DryRunFailed extends Schema.TaggedError<DryRunFailed, { readonly DryRunFailed: unique symbol }>()(
  'DryRunFailed',
  { message: Schema.String },
) {}

/** A build of `llama-fit-params`: its file and the stamp of it. */
interface Tool {
  readonly file: string;
  readonly build: string;
}

/** What a dry run depends on. Its environment may hold an API key: a key is never logged. */
interface Run {
  readonly tool: Tool;
  /** The stamp of the model file. */
  readonly model: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
}

/** The dry run of the last command launched. */
interface Latest {
  readonly command: BuiltCommand;
  readonly dryRun: Option.Option<DryRun>;
}

/**
 * The dry runs of the models llama-webui launches (`llama-fit-params`, beside llama-server): what llama.cpp makes of a
 * model without loading it. It opens a context on the cards for the time it takes, a few hundred MiB each, so it only
 * runs before a launch, never beside a loaded model.
 */
export class DryRuns extends Context.Service<
  DryRuns,
  {
    /**
     * Runs the dry run of `command`, unless it was done for the same model file, arguments and llama.cpp build. Never
     * fails, and gives up after a few seconds: a launch does not depend on it. Then waits, for a bounded time too, for a
     * killed tool that is not gone yet; none runs beside it.
     */
    readonly prepare: (command: BuiltCommand) => Effect.Effect<void>;
    /** What `prepare` found for this very command; none when it was not the last one, or had no result. */
    readonly of: (command: BuiltCommand) => Effect.Effect<Option.Option<DryRun>>;
  }
>()('@llama-webui/app/server/memory/DryRuns') {
  static readonly layerWith = (options: {
    /** For the whole of it, the reading of `--help` included. */
    readonly timeout: Duration.Input;
    /** How long a launch then waits for a killed tool that does not end (a call stuck in a driver). */
    readonly stuckTimeout: Duration.Input;
  }): Layer.Layer<
    DryRuns,
    never,
    GgufReader | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  > =>
    Layer.effect(
      DryRuns,
      Effect.gen(function* () {
        const reader = yield* GgufReader;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const platform = Context.make(FileSystem.FileSystem, fs).pipe(Context.add(Path.Path, paths));
        const latest = yield* Ref.make(Option.none<Latest>());
        /** Completes when the last tool that outlived its kill is gone: until then it holds memory on the cards. */
        const stuck = yield* Ref.make(Option.none<Deferred.Deferred<void>>());

        /** `use` on `binary args…`, killed when it ends: the graph is read long before the program is done. */
        const running = <A, E>(
          binary: string,
          args: ReadonlyArray<string>,
          more: ChildProcess.CommandOptions,
          use: (handle: ChildProcessSpawner.ChildProcessHandle) => Effect.Effect<A, E>,
        ) =>
          Effect.acquireUseRelease(
            Scope.make(),
            Effect.fnUntraced(function* (own) {
              const before = yield* Ref.get(stuck);
              if (Option.isSome(before) && !(yield* Deferred.isDone(before.value)))
                return yield* DryRunFailed.make({ message: 'the last llama-fit-params has not ended yet' });
              const command = ChildProcess.make(binary, args, { stdin: 'ignore', killSignal: 'SIGKILL', ...more });
              return yield* spawner.spawn(command).pipe(Scope.provide(own), Effect.flatMap(use));
            }),
            Effect.fnUntraced(function* (own) {
              const gone = yield* Deferred.make<void>();
              const onClosed = Deferred.succeed(gone, undefined).pipe(Effect.asVoid);
              const closed = yield* closeWithin({ scope: own, name: TOOL, onClosed });
              if (!closed) yield* Ref.set(stuck, Option.some(gone));
            }),
          );

        /** The flags `tool` takes. */
        const readCatalog = Effect.fnUntraced(function* (tool: Tool) {
          yield* cacheLoad('fit_flags');
          const [text, code] = yield* running(tool.file, ['--help'], { stderr: 'ignore' }, ({ stdout, exitCode }) =>
            Effect.all([boundedText(stdout, MAX_HELP), exitCode], { concurrency: 2 }),
          );
          if (code !== 0) return yield* DryRunFailed.make({ message: `${TOOL} --help exited with code ${code}` });
          const catalog = catalogOfHelp(text);
          return catalog ?? (yield* DryRunFailed.make({ message: `${TOOL} --help lists no flag` }));
        });
        const catalogs = yield* Cache.makeWith(readCatalog, {
          capacity: CAPACITY,
          timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        });

        const readGraph = Effect.fnUntraced(function* ({ tool, cwd, args, env }: Run) {
          yield* cacheLoad('dry_runs');
          yield* cacheLookup('fit_flags');
          const catalog = yield* Cache.get(catalogs, tool);
          const log = dryRunReader();
          yield* running(
            tool.file,
            dryRunArgs(catalog, args),
            {
              cwd,
              env: { ...env, ...DRY_RUN_ENV, ...HIDDEN },
              extendEnv: true,
              stdout: 'ignore',
            },
            ({ stderr }) =>
              stderr.pipe(Stream.decodeText, Stream.splitLines, Stream.takeUntil(log.line), Stream.runDrain),
          );
          return Option.fromNullishOr(log.result());
        });
        // A graph stays until 32 others push it out; a failure, or a log without a whole graph, is not kept.
        const runs = yield* Cache.makeWith(readGraph, {
          capacity: CAPACITY,
          timeToLive: (exit) => (Exit.isSuccess(exit) && Option.isSome(exit.value) ? Duration.infinity : Duration.zero),
        });

        const dryRunOf = Effect.fn('DryRuns.dryRunOf')(function* ({ argv, cwd, env }: BuiltCommand) {
          const { binary, args } = serverCommand(argv);
          const found = yield* Option.match(Option.fromNullishOr(fitParamsBinary(binary)), {
            onNone: () => Effect.succeedNone,
            // As the launch finds llama-server: a path from the folder of the command, a bare name in the PATH.
            onSome: (name) =>
              Effect.provideContext(which(Str.includes('/')(name) ? paths.resolve(cwd, name) : name), platform),
          });
          const file = modelOfArgs(args);
          if (Option.isNone(found) || Option.isNone(file)) return Option.none<DryRun>();
          const tool: Tool = { file: found.value, build: stampOf([yield* fs.stat(found.value)]) };
          const run: Run = { tool, model: yield* reader.stamp(paths.resolve(cwd, file.value)), cwd, args, env };
          yield* cacheLookup('dry_runs');
          return yield* Cache.get(runs, run);
        });

        /** Waits for a tool that outlived its kill, for a launch not to share the cards with it; not for ever. */
        const waitForStuck = Effect.gen(function* () {
          const last = yield* Ref.get(stuck);
          if (Option.isNone(last)) return;
          const gone = yield* Deferred.await(last.value).pipe(Effect.timeoutOption(options.stuckTimeout));
          if (Option.isNone(gone))
            return yield* Effect.logWarning(`${TOOL} still has not ended: the launch goes on beside it`);
          yield* Ref.set(stuck, Option.none());
        });

        const prepare = Effect.fn('DryRuns.prepare')(function* (command: BuiltCommand) {
          const dryRun = yield* dryRunOf(command).pipe(
            Effect.timeout(options.timeout),
            Effect.catch((error) =>
              Effect.logWarning(`no dry run of the model: ${error.message}`).pipe(Effect.as(Option.none<DryRun>())),
            ),
          );
          yield* Ref.set(latest, Option.some({ command, dryRun }));
          yield* waitForStuck;
        });

        return DryRuns.of({
          prepare,
          of: (command) =>
            Ref.get(latest).pipe(
              Effect.map(Option.filter((l) => l.command === command)),
              Effect.map(Option.flatMap((l) => l.dryRun)),
            ),
        });
      }),
    );

  /**
   * Given up after 3 s: a dry run takes a few tenths of a second once the header of the model is in the page cache. A tool
   * stuck past its kill holds the launch 10 s more at most.
   */
  static readonly layer = DryRuns.layerWith({ timeout: '3 seconds', stuckTimeout: '10 seconds' });

  /** No dry run at all: every map is computed. */
  static readonly layerNone: Layer.Layer<DryRuns> = Layer.succeed(DryRuns, {
    prepare: () => Effect.void,
    of: () => Effect.succeedNone,
  });
}
