import { Array as Arr, Effect, Option } from 'effect';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { Flags } from '../flags/Flags.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';

/** What the server reads of the configured llama.cpp. */
export interface SoftwareInfo {
  readonly build: number | null;
  readonly commit: string | null;
  readonly flags: ReadonlyArray<string>;
}

const BUILD = /^b(\d+) \((\w+)\)$/;

/** “b12119 (6f1e65437)” as its build and commit. */
export const parseBuild = (version: string | null): Pick<SoftwareInfo, 'build' | 'commit'> =>
  Option.fromNullishOr(version === null ? null : BUILD.exec(version)).pipe(
    Option.match({
      onNone: () => ({ build: null, commit: null }),
      onSome: (m) => ({ build: Number(m[1]), commit: m[2] ?? null }),
    }),
  );

/**
 * The build of the `binary` setting (`BenchHardware.build`) and the flags of its `--help` (`Flags.catalog`); what
 * cannot be read is unknown, or empty. It never fails.
 */
export const readSoftware: Effect.Effect<SoftwareInfo, never, SettingsRepo | BenchHardware | Flags> = Effect.gen(
  function* () {
    const { binary } = yield* SettingsRepo.use((settings) => settings.get);
    const build = yield* BenchHardware.use((hardware) => hardware.build(binary));
    const flags = yield* Flags.use((f) => f.catalog).pipe(
      Effect.map((catalog) => Arr.flatMap(catalog.flags, (f) => f.names)),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    return { ...parseBuild(build), flags };
  },
).pipe(Effect.withSpan('tuning.readSoftware'));
