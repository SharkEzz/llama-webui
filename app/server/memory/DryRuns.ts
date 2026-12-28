import {
  catalogOfHelp,
  DRY_RUN_ENV,
  type DryRun,
  dryRunArgs,
  dryRunReader,
  fitParamsBinary,
  type FlagCatalog,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Context,
  type Duration,
  Effect,
  FileSystem,
  Layer,
  MutableHashMap,
  Option,
  Path,
  Record,
  Ref,
  Scope,
  Stream,
} from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { which } from '../bench/which.ts';
import { GgufReader, stampOf } from '../models/GgufReader.ts';
import { boundedText } from '../process/bounded.ts';
import { closeWithin } from '../process/followed.ts';
import type { BuiltCommand } from '../supervisor/command.ts';
import { modelOfArgs, serverCommand } from './serverArgs.ts';

/** The dry runs kept: a profile started again does not run it again. */
const CAPACITY = 32;
const MAX_HELP = 1024 * 1024;
/** Where llama.cpp also reads the file it logs to: the dry run must not write to the server's. */
const LOG_FILE_VARIABLE = 'LLAMA_ARG_LOG_FILE';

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
     * fails, and gives up after a few seconds: a launch does not depend on it.
     */
    readonly prepare: (command: BuiltCommand) => Effect.Effect<void>;
    /** What `prepare` found for this very command; none when it was not the last one, or had no result. */
    readonly of: (command: BuiltCommand) => Effect.Effect<Option.Option<DryRun>>;
  }
>()('@llama-webui/app/server/memory/DryRuns') {
  static readonly layerWith = (options: {
    /** For the whole of it, the reading of `--help` included. */
    readonly timeout: Duration.Input;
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
        const catalogs = MutableHashMap.empty<string, FlagCatalog>();
        const done = MutableHashMap.empty<string, DryRun>();

        /** `use` on `binary args…`, killed when it ends: the graph is read long before the program is done. */
        const running = <A, E>(
          binary: string,
          args: ReadonlyArray<string>,
          more: ChildProcess.CommandOptions,
          use: (handle: ChildProcessSpawner.ChildProcessHandle) => Effect.Effect<A, E>,
        ) =>
          Effect.acquireUseRelease(
            Scope.make(),
            (own) =>
              spawner
                .spawn(ChildProcess.make(binary, args, { stdin: 'ignore', killSignal: 'SIGKILL', ...more }))
                .pipe(Scope.provide(own), Effect.flatMap(use)),
            (own) => closeWithin({ scope: own, name: 'llama-fit-params' }),
          );

        /** The flags `binary` takes, read once per build of it. */
        const catalogOf = Effect.fnUntraced(function* (binary: string, stamp: string) {
          const key = `${binary}\0${stamp}`;
          const known = MutableHashMap.get(catalogs, key);
          if (Option.isSome(known)) return known;
          const text = yield* running(binary, ['--help'], { stderr: 'ignore' }, ({ stdout }) =>
            boundedText(stdout, MAX_HELP),
          );
          const catalog = Option.fromNullishOr(catalogOfHelp(text));
          if (Option.isSome(catalog)) MutableHashMap.set(catalogs, key, catalog.value);
          return catalog;
        });

        const dryRunOf = Effect.fn('DryRuns.dryRunOf')(function* (command: BuiltCommand) {
          const { binary, args } = serverCommand(command.argv);
          const tool = yield* Option.match(Option.fromNullishOr(fitParamsBinary(binary)), {
            onNone: () => Effect.succeedNone,
            onSome: (name) => Effect.provideContext(which(name), platform),
          });
          const model = modelOfArgs(args);
          if (Option.isNone(tool) || Option.isNone(model)) return Option.none<DryRun>();
          const build = stampOf([yield* fs.stat(tool.value)]);
          const file = yield* reader.stamp(paths.resolve(command.cwd, model.value));
          const env = Arr.map(Record.toEntries(command.env), ([name, value]) => `${name}=${value}`);
          const key = Arr.join([tool.value, build, file, command.cwd, ...args, '', ...env], '\0');
          const known = MutableHashMap.get(done, key);
          if (Option.isSome(known)) return known;
          const catalog = yield* catalogOf(tool.value, build);
          if (Option.isNone(catalog)) return Option.none<DryRun>();
          const log = dryRunReader();
          yield* running(
            tool.value,
            dryRunArgs(catalog.value, args),
            {
              cwd: command.cwd,
              env: { ...command.env, ...DRY_RUN_ENV, [LOG_FILE_VARIABLE]: undefined },
              extendEnv: true,
              stdout: 'ignore',
            },
            ({ stderr }) =>
              stderr.pipe(Stream.decodeText, Stream.splitLines, Stream.takeUntil(log.line), Stream.runDrain),
          );
          const result = Option.fromNullishOr(log.result());
          if (Option.isSome(result)) {
            if (MutableHashMap.size(done) >= CAPACITY) MutableHashMap.clear(done);
            MutableHashMap.set(done, key, result.value);
          }
          return result;
        });

        const prepare = Effect.fn('DryRuns.prepare')(function* (command: BuiltCommand) {
          const dryRun = yield* dryRunOf(command).pipe(
            Effect.timeout(options.timeout),
            Effect.catch((error) =>
              Effect.logWarning(`no dry run of the model: ${error.message}`).pipe(Effect.as(Option.none<DryRun>())),
            ),
          );
          yield* Ref.set(latest, Option.some({ command, dryRun }));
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

  /** Given up after 3 s: a dry run takes a few tenths of a second once the header of the model is in the page cache. */
  static readonly layer = DryRuns.layerWith({ timeout: '3 seconds' });

  /** No dry run at all: every map is computed. */
  static readonly layerNone: Layer.Layer<DryRuns> = Layer.succeed(DryRuns, {
    prepare: () => Effect.void,
    of: () => Effect.succeedNone,
  });
}
