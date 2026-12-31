import { Array as Arr, Effect, Record as Rec, Schema } from 'effect';
import { onlyUnixSockets, UNIX_SOCKET_MESSAGE } from './llama/health.ts';

/** A shell environment variable name. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A non-empty string. */
const Required = Schema.String.check(Schema.isMinLength(1, { message: 'Required' }));

/** One API key, as an `Authorization` header and `LLAMA_API_KEY` (a list separated by commas) can both carry it. */
const ApiKey = Schema.String.check(
  Schema.isPattern(/^[\x21-\x2b\x2d-\x7e]*$/, { message: 'One key, without spaces, commas or accents' }),
);

/** The bounds of a number setting, both included. */
interface Range {
  readonly min: number;
  readonly max: number;
}
export const PORT_RANGE: Range = { min: 1, max: 65_535 };
export const DOWNLOADS_RANGE: Range = { min: 1, max: 5 };
export const POLL_INTERVAL_RANGE: Range = { min: 250, max: 60_000 };
export const HISTORY_RANGE: Range = { min: 30, max: 1800 };

/** An integer of `range`, with the message of its bound. */
const IntBetween = ({ min: minimum, max: maximum }: Range, message: string) =>
  Schema.Number.annotate({ message: 'Expected a number' }).check(
    Schema.isFinite({ message: 'Expected a number' }),
    Schema.isInt({ message: 'Expected an integer' }),
    Schema.isBetween({ minimum, maximum }, { message }),
  );

/** Variables added to the environment of what llama-webui starts; each name is a shell name. */
export const EnvVars = Schema.Record(Schema.String, Schema.String).check(
  Schema.makeFilter((env) =>
    Arr.flatMap(Rec.keys(env), (name) =>
      ENV_NAME.test(name) ? [] : [{ path: [name], issue: `invalid variable name “${name}”` }],
    ),
  ),
);

const Collectors = Schema.Struct({
  nvml: Schema.Boolean.annotate({
    description: 'Read NVIDIA GPUs through libnvidia-ml (NVML) instead of nvidia-smi. Requires restart.',
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  system: Schema.Boolean.annotate({ description: 'Collect CPU, RAM, load average and DRAM bandwidth samples.' }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  disk: Schema.Boolean.annotate({ description: 'Collect per-disk and model disk read/write throughput.' }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
}).annotate({
  identifier: 'CollectorsConfig',
  description: 'Enabled hardware telemetry collectors.',
  message: 'Expected object',
});

const Theme = Schema.Literals(['system', 'light', 'dark']);

/** The defaults, those of the Nitro server; each field of `Settings` takes its own when the key is missing. */
const DEFAULTS = {
  binary: 'llama-server',
  // llama-server listens on loopback by default, like llama-webui (#27).
  host: '127.0.0.1',
  port: 8080,
  apiKey: '',
  modelsDir: '~/models',
  maxConcurrentDownloads: 1,
  checkModelUpdates: true,
  checkLlamaUpdates: true,
  pollIntervalMs: 1000,
  historySeconds: 300,
  hiddenGpus: [] as ReadonlyArray<string>,
  defaultProfileId: null,
  onboardingDone: false,
  collectors: { nvml: true, system: true, disk: true },
  theme: 'system' as typeof Theme.Type,
  env: {},
} as const;

/** The end of a description: the bounds of a number setting, the default. */
const within = (range: Range, value: number) => `(${range.min}–${range.max}, default: ${value})`;

/** The settings of llama-webui, stored key by key; a missing key takes its default. */
export const Settings = Schema.Struct({
  binary: Required.annotate({
    description: `Path or command name of the llama-server binary (default: "${DEFAULTS.binary}").`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.binary))),
  host: Required.check(Schema.makeFilter((host) => (onlyUnixSockets(host) ? UNIX_SOCKET_MESSAGE : undefined)))
    .annotate({
      description: `Default --host for llama-server when a profile does not set one (default: "${DEFAULTS.host}").`,
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.host))),
  port: IntBetween(PORT_RANGE, `Port between ${PORT_RANGE.min} and ${PORT_RANGE.max}`)
    .annotate({
      description: `Default --port for llama-server and external server detection ${within(PORT_RANGE, DEFAULTS.port)}.`,
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.port))),
  apiKey: ApiKey.annotate({
    description:
      'API key of llama-server, empty for none: passed as LLAMA_API_KEY to the servers launched when their profile sets no key, and sent to an external server (default: "").',
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.apiKey))),
  modelsDir: Required.annotate({
    description: `Root folder scanned for GGUF models (~ expanded, default: "${DEFAULTS.modelsDir}").`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.modelsDir))),
  maxConcurrentDownloads: IntBetween(DOWNLOADS_RANGE, `Between ${DOWNLOADS_RANGE.min} and ${DOWNLOADS_RANGE.max}`)
    .annotate({
      description: `Maximum number of simultaneous model downloads ${within(DOWNLOADS_RANGE, DEFAULTS.maxConcurrentDownloads)}.`,
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.maxConcurrentDownloads))),
  checkModelUpdates: Schema.Boolean.annotate({
    description: `Look for new versions of the local models on Hugging Face when the Models page opens (default: ${DEFAULTS.checkModelUpdates}).`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.checkModelUpdates))),
  checkLlamaUpdates: Schema.Boolean.annotate({
    description: `Look for new llama.cpp commits on GitHub when the Settings page opens, once llama.cpp is cloned (default: ${DEFAULTS.checkLlamaUpdates}).`,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.checkLlamaUpdates))),
  pollIntervalMs: IntBetween(
    POLL_INTERVAL_RANGE,
    `Between ${POLL_INTERVAL_RANGE.min} and ${POLL_INTERVAL_RANGE.max} ms`,
  )
    .annotate({
      description: `Monitoring polling interval in milliseconds ${within(POLL_INTERVAL_RANGE, DEFAULTS.pollIntervalMs)}.`,
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.pollIntervalMs))),
  historySeconds: IntBetween(HISTORY_RANGE, `Between ${HISTORY_RANGE.min} and ${HISTORY_RANGE.max} s`)
    .annotate({
      description: `In-memory monitoring history window in seconds ${within(HISTORY_RANGE, DEFAULTS.historySeconds)}.`,
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.historySeconds))),
  /** Bus ids of the GPUs that are not read. */
  hiddenGpus: Schema.Array(Schema.String)
    .annotate({ description: 'PCI bus IDs of GPUs excluded from monitoring reads.' })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.hiddenGpus))),
  defaultProfileId: Schema.NullOr(Schema.Int)
    .annotate({ description: 'Profile ID pre-selected on the Launchpad, or null.' })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.defaultProfileId))),
  onboardingDone: Schema.Boolean.annotate({
    description: 'Whether the first-run setup checklist has been dismissed.',
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.onboardingDone))),
  collectors: Collectors.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  theme: Theme.annotate({ description: 'UI color scheme: system, light or dark.' }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.theme)),
  ),
  env: EnvVars.annotate({
    description:
      'Global environment variables passed to every launched llama-server and llama-bench process. A patch cannot set the variables of the reserved flags (LLAMA_ARG_MODEL, LLAMA_ARG_MMPROJ…).',
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULTS.env))),
}).annotate({
  identifier: 'Settings',
  description:
    'Application settings persisted in SQLite. Changes apply immediately except collectors.nvml, which requires restarting llama-webui.',
  message: 'Expected object',
});
export type Settings = typeof Settings.Type;
export type ThemeMode = Settings['theme'];

/** How long the last check for updates (models, llama.cpp) is good for. */
export const UPDATE_CHECK_HOURS = 6;

/** The settings of a new data directory. */
export const DEFAULT_SETTINGS: Settings = DEFAULTS;
