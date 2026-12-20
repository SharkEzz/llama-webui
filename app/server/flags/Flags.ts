import { FlagsUnavailable } from '@llama-webui/shared';
import { Cache, Context, Duration, Effect, Exit, FileSystem, Layer, Option, Path } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { catalogOfHelp, type FlagCatalog } from 'llamacpp-js/flags';
import { which } from '../bench/which.ts';
import { expandHome } from '../config/Home.ts';
import { boundedText } from '../process/bounded.ts';
import { CacheMetrics, cacheLoad, cacheLookup } from '../runtime/Metrics.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';

/** How long `--help` may run, and how much it may print. */
const HELP_TIMEOUT = '5 seconds';
const MAX_OUTPUT = 16 * 1024 * 1024;

/** The flags of the configured llama-server, from its `--help`. */
export class Flags extends Context.Service<
  Flags,
  {
    /**
     * The flags of the `binary` setting's `--help` (`~` expanded), cached per binary path while the file it names keeps
     * its modification time and size: a rebuild of llama.cpp at the same path is read again.
     */
    readonly catalog: Effect.Effect<FlagCatalog, FlagsUnavailable>;
  }
>()('@llama-webui/app/server/flags/Flags') {
  static readonly layer: Layer.Layer<
    Flags,
    never,
    SettingsRepo | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  > = Layer.effect(
    Flags,
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const platform = Context.make(FileSystem.FileSystem, fs).pipe(Context.add(Path.Path, paths));

      /** `<mtime ms>:<size>` of the file `binary` names (found in the PATH for a bare name); empty without one. */
      const stampOf = Effect.fnUntraced(function* (binary: string) {
        const found = yield* Effect.provideContext(which(binary), platform);
        const info = yield* fs.stat(Option.getOrElse(found, () => binary)).pipe(Effect.option);
        return Option.match(info, {
          onNone: () => '',
          onSome: (i) => `${Option.match(i.mtime, { onNone: () => 0, onSome: (d) => d.getTime() })}:${i.size}`,
        });
      });

      /** `<binary> --help` parsed; the reason it gave no catalogue is not kept, only that it gave none. */
      const readHelp = Effect.fn('Flags.readHelp')(
        function* (binary: string) {
          yield* cacheLoad('flags');
          const handle = yield* spawner.spawn(
            ChildProcess.make(binary, ['--help'], { stdin: 'ignore', stderr: 'ignore', forceKillAfter: '1 second' }),
          );
          const [text, code] = yield* Effect.all([boundedText(handle.stdout, MAX_OUTPUT), handle.exitCode], {
            concurrency: 2,
          });
          if (code !== 0) return yield* Effect.fail(`exit code ${code}`);
          const catalog = catalogOfHelp(text);
          return catalog ?? (yield* Effect.fail('no flag listed'));
        },
        Effect.scoped,
        Effect.timeout(HELP_TIMEOUT),
        Effect.trackDuration(CacheMetrics.flagsHelp),
        (effect, binary) =>
          Effect.mapError(effect, () => FlagsUnavailable.make({ message: `llama-server --help failed (${binary})` })),
      );

      /** The catalogue of `binary` and the stamp of its file, read before `--help` runs. */
      const load = (binary: string) => Effect.all({ stamp: stampOf(binary), catalog: readHelp(binary) });

      // A success stays until its file's stamp changes; a failure is not kept, so the next call runs `--help` again.
      const cache = yield* Cache.makeWith(load, {
        capacity: Number.MAX_SAFE_INTEGER,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      });

      const catalog = Effect.gen(function* () {
        const { binary } = yield* settings.get;
        const path = yield* Effect.provideContext(expandHome(binary), platform);
        yield* cacheLookup('flags');
        const current = yield* stampOf(path);
        yield* Cache.invalidateWhen(cache, path, (entry) => entry.stamp !== current);
        const entry = yield* Cache.get(cache, path);
        return entry.catalog;
      }).pipe(Effect.withSpan('Flags.catalog'));

      return Flags.of({ catalog });
    }),
  );
}
