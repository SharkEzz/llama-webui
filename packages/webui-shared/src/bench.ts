import { Array as Arr, Effect, Option, Predicate, Record as Rec, Schema, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { flagNameOf, isFlag } from './llama/flags.ts';
import { GGUF_FILE } from './models.ts';
import { LaunchEnv, reservedFlag, reservedFlagMessage, SpecType } from './profile.ts';
import { LoadProgress } from './server.ts';
import type { FitVerdict } from './tuning.ts';

export const CACHE_TYPES = ['f32', 'f16', 'bf16', 'f8_e4m3', 'q8_0', 'q4_0', 'q4_1', 'iq4_nl', 'q5_0', 'q5_1'] as const;
export type CacheType = (typeof CACHE_TYPES)[number];
export const SPLIT_MODES = ['none', 'layer', 'row', 'tensor'] as const;
export const FLASH_ATTN = ['on', 'off', 'auto'] as const;
/** The flags whose values the app lists itself, which a llama.cpp build may add to or remove. */
export const LISTED_VALUES: ReadonlyArray<readonly [flag: string, values: ReadonlyArray<string>]> = [
  ['-sm', SPLIT_MODES],
  ['-fa', FLASH_ATTN],
  ['-ctk', CACHE_TYPES],
  ['-ctv', CACHE_TYPES],
];

/** An integer between `min` and `max`; `message` replaces every one of its messages when given. */
const int = (min: number, max = 1_000_000, message?: string) =>
  Schema.Number.annotate({ message: message ?? 'expected a number' }).check(
    Schema.isFinite({ message: message ?? 'expected a number' }),
    Schema.isInt({ message: message ?? 'expected an integer' }),
    Schema.isGreaterThanOrEqualTo(min, { message: message ?? `at least ${min}` }),
    Schema.isLessThanOrEqualTo(max, { message: message ?? `at most ${max}` }),
  );

const nglMessage = 'a number, “all” or “auto”';
const Ngl = Schema.Union([int(0, 9999, nglMessage), Schema.Literal('all'), Schema.Literal('auto')]).annotate({
  message: nglMessage,
});
const Override = Schema.String.check(
  Schema.isPattern(/^[^=,;]+=[^=,;]+$/, { message: 'expected pattern=buffer (e.g. exps=CPU)' }),
);
const DeviceName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z]+\d*$/, { message: 'expected a device name (e.g. CUDA0)' }),
);
const Proportion = Schema.Number.annotate({ message: 'expected a number' }).check(
  Schema.isFinite({ message: 'expected a number' }),
  Schema.isGreaterThanOrEqualTo(0, { message: 'expected a positive proportion' }),
);
const SplitMode = Schema.Literals(SPLIT_MODES).annotate({ message: 'none, layer, row or tensor' });
const FlashAttn = Schema.Literals(FLASH_ATTN).annotate({ message: 'on, off or auto' });
const Cache = Schema.Literals(CACHE_TYPES).annotate({ message: 'unknown cache type' });

/** The rules of each field, one schema per field: a sweep's space lists values of the same schemas. */
export const BENCH_FIELDS = {
  ngl: Ngl,
  ot: Schema.Array(Override),
  ncmoe: int(0, 9999),
  dev: Schema.Array(DeviceName),
  ts: Schema.Array(Proportion),
  sm: SplitMode,
  fa: FlashAttn,
  ctk: Cache,
  ctv: Cache,
  t: int(1, 1024),
  b: int(1),
  ub: int(1),
};

/**
 * The spec's flags, in a form shared by both tools, as a person writes them (strict: decoded with an unknown key
 * refused). Missing key = the tool's default.
 */
export const BenchParams = Schema.Struct({
  ngl: Schema.optionalKey(BENCH_FIELDS.ngl),
  ot: Schema.optionalKey(BENCH_FIELDS.ot),
  ncmoe: Schema.optionalKey(BENCH_FIELDS.ncmoe),
  dev: Schema.optionalKey(BENCH_FIELDS.dev),
  ts: Schema.optionalKey(BENCH_FIELDS.ts),
  sm: Schema.optionalKey(BENCH_FIELDS.sm),
  fa: Schema.optionalKey(BENCH_FIELDS.fa),
  ctk: Schema.optionalKey(BENCH_FIELDS.ctk),
  ctv: Schema.optionalKey(BENCH_FIELDS.ctv),
  t: Schema.optionalKey(BENCH_FIELDS.t),
  b: Schema.optionalKey(BENCH_FIELDS.b),
  ub: Schema.optionalKey(BENCH_FIELDS.ub),
}).annotate({
  identifier: 'BenchParams',
  description:
    'Validated llama.cpp performance flags shared by llama-bench and llama-server (ngl, ot, ncmoe, dev, ts, sm, fa, ctk, ctv, t, b, ub).',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type BenchParams = typeof BenchParams.Type;
type Key = keyof BenchParams;

/** The flags as they are stored: the fields of `BenchParams` without its rules (a reply carries what is stored). */
export const StoredBenchParams = Schema.Struct({
  ngl: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.Literal('all'), Schema.Literal('auto')])),
  ot: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  ncmoe: Schema.optionalKey(Schema.Finite),
  dev: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  ts: Schema.Finite.pipe(Schema.Array, Schema.optionalKey),
  sm: Schema.optionalKey(Schema.Literals(SPLIT_MODES)),
  fa: Schema.optionalKey(Schema.Literals(FLASH_ATTN)),
  ctk: Schema.optionalKey(Schema.Literals(CACHE_TYPES)),
  ctv: Schema.optionalKey(Schema.Literals(CACHE_TYPES)),
  t: Schema.optionalKey(Schema.Finite),
  b: Schema.optionalKey(Schema.Finite),
  ub: Schema.optionalKey(Schema.Finite),
}).annotate({
  identifier: 'StoredBenchParams',
  description: 'Stored llama.cpp flags associated with a benchmark run, draft or sweep.',
}) satisfies Schema.Codec<BenchParams>;

/** The flag of a field, as llama-webui passes it to llama-server and to llama-bench: a field has the name of its flag. */
export const paramFlag = (key: Key): string => `-${key}`;

interface Field {
  readonly key: Key;
  readonly long: ReadonlyArray<string>;
}

/** Fixed field order, with the llama-server long forms of each field's flag. */
const FIELDS: ReadonlyArray<Field> = [
  { key: 'ngl', long: ['--gpu-layers', '--n-gpu-layers'] },
  { key: 'ot', long: ['--override-tensor'] },
  { key: 'ncmoe', long: ['--n-cpu-moe'] },
  { key: 'dev', long: ['--device'] },
  { key: 'ts', long: ['--tensor-split'] },
  { key: 'sm', long: ['--split-mode'] },
  { key: 'fa', long: ['--flash-attn'] },
  { key: 'ctk', long: ['--cache-type-k'] },
  { key: 'ctv', long: ['--cache-type-v'] },
  { key: 't', long: ['--threads'] },
  { key: 'b', long: ['--batch-size'] },
  { key: 'ub', long: ['--ubatch-size'] },
];
/** The flags of the fields (`-ngl`, `-ot`…). */
export const PARAM_FLAGS: ReadonlyArray<string> = Arr.map(FIELDS, (f) => paramFlag(f.key));
/** Fixed field order (translation, cartesian product of a sweep, labels). */
export const FIELD_ORDER: ReadonlyArray<Key> = Arr.map(FIELDS, (f) => f.key);
const BY_FLAG = new Map(
  Arr.flatMap(FIELDS, (f) => Arr.map([paramFlag(f.key), ...f.long], (flag) => [flag, f] as const)),
);

export const BenchKind = Schema.Literals(['bench', 'server']).annotate({
  identifier: 'BenchKind',
  description: 'Measurement backend: llama-bench CLI (bench) or a trial llama-server instance (server).',
});
export type BenchKind = typeof BenchKind.Type;
/** Prefix of the error recorded for a run that ran out of memory. */
export const OOM_ERROR = 'Out of memory';
/** Prefixes written by earlier versions, still present in existing databases. */
const LEGACY_OOM_ERRORS: ReadonlyArray<string> = ['Mémoire insuffisante'];
/** True when a run's error is an out-of-memory failure (current or legacy wording). */
export const isOomError = (error: string | null | undefined): boolean =>
  Predicate.isString(error) &&
  (Str.startsWith(OOM_ERROR)(error) || Arr.some(LEGACY_OOM_ERRORS, (prefix) => Str.startsWith(prefix)(error)));

/** `queued`: a sweep item waiting its turn. */
export const BenchStatus = Schema.Literals(['queued', 'running', 'ok', 'failed', 'cancelled', 'interrupted']).annotate({
  identifier: 'BenchStatus',
  description: 'Execution status of a benchmark run or sweep item.',
});
export type BenchStatus = typeof BenchStatus.Type;

/** The flag of an argument (the part before `=`) when one of the fields covers it, with the field to use. */
const fieldIssue = (arg: string): Option.Option<string> => {
  const flag = flagNameOf(arg);
  return Option.map(
    Option.fromUndefinedOr(BY_FLAG.get(flag)),
    (field) => `${flag}: use the ${paramFlag(field.key)} field`,
  );
};

/** An argument check can also inspect the argument list when the editor or schema has parsed it. */
export type ArgIssue = (input: { arg: string; index?: number; args?: ReadonlyArray<string> }) => Option.Option<string>;

/** Why an argument of “Other server flags” is refused: a reserved flag, or a flag one of the fields covers. */
export const serverArgIssue: ArgIssue = ({ arg }) => {
  const reserved = reservedFlag(arg);
  if (reserved !== undefined) return Option.some(reservedFlagMessage(reserved));
  return fieldIssue(arg);
};

/** The llama-bench flags llama-webui sets on every run (model, output, repetitions, test sizes) or that print and exit. */
export const BENCH_MANAGED_FLAGS: ReadonlyArray<string> = [
  '-m',
  '--model',
  '-hf',
  '-hfr',
  '--hf-repo',
  '-hff',
  '--hf-file',
  '-hft',
  '--hf-token',
  '-o',
  '--output',
  '-oe',
  '--output-err',
  '-r',
  '--repetitions',
  '-p',
  '--n-prompt',
  '-n',
  '--n-gen',
  '-pg',
  '--progress',
  '--list-devices',
  '-h',
  '--help',
  '--version',
];
const BENCH_MANAGED = new Set(BENCH_MANAGED_FLAGS);

export const isLazyModeFlag = (arg: string): boolean => Arr.contains(['-lzm', '--lazy-mode'], flagNameOf(arg));

/** The llama-bench flags with a short form: the short one, and the name both are counted under. */
const BENCH_ALIASES: Readonly<Record<string, string>> = {
  '-C': '--cpu-mask',
  '-at': '--act-type',
  '-d': '--n-depth',
  '-dio': '--direct-io',
  '-embd': '--embeddings',
  '-fitc': '--fit-ctx',
  '-fitt': '--fit-target',
  '-lm': '--load-mode',
  '-lzm': '--lazy-mode',
  '-mg': '--main-gpu',
  '-mmp': '--mmap',
  '-nkvo': '--no-kv-offload',
  '-nopo': '--no-op-offload',
  '-rpc': '--rpc',
  '-v': '--verbose',
};
const benchFlagOf = (arg: string): string => {
  const flag = flagNameOf(arg);
  return BENCH_ALIASES[flag] ?? flag;
};
/** A range of llama-bench: `0-50`, `0-50+10`, `1-64*2`. */
const BENCH_RANGE = /^\d+-\d+([+*]\d+)?$/;

/**
 * Why an argument of “llama-bench flags” is refused: a flag llama-webui sets, a flag one of the fields covers, or
 * several values for one flag, as a list, a range or the flag repeated (llama-bench runs one test per value where the
 * app reads one result).
 */
export const benchArgIssue: ArgIssue = ({ arg, index = 0, args = [] }) => {
  const flag = flagNameOf(arg);
  const name = benchFlagOf(arg);
  if (isFlag(arg) && Arr.some(Arr.take(args, index), (before) => isFlag(before) && benchFlagOf(before) === name))
    return Option.some(`set ${name} only once`);
  if (BENCH_MANAGED.has(flag)) return Option.some(`${flag} is set by llama-webui for every llama-bench run`);
  const field = fieldIssue(arg);
  if (Option.isSome(field)) return field;
  if (Str.includes(',')(arg)) return Option.some('one value only: a list would run several tests');
  return BENCH_RANGE.test(arg) ? Option.some('one value only: a range would run several tests') : Option.none();
};

/** An array of arguments refused at the index of each argument `issue` names. */
const argsField = (issue: ArgIssue) =>
  Schema.Array(Schema.String)
    .check(
      Schema.makeFilter((args) =>
        Arr.flatMap(args, (arg, index) =>
          Option.match(issue({ arg, index, args }), {
            onNone: () => [],
            onSome: (message) => [{ path: [index], issue: message }],
          }),
        ),
      ),
    )
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

/** “Other server flags”: rejects reserved flags and those covered by a field, at the offending index. */
export const serverArgsField = argsField(serverArgIssue);

/**
 * “llama-bench flags”: rejects the flags llama-webui sets, those covered by a field and several values for one flag, at the
 * offending index.
 */
export const benchArgsField = argsField(benchArgIssue);

const ModelPath = Schema.String.annotate({ message: 'required' })
  .check(
    Schema.isStartingWith('/', { message: 'expected an absolute path' }),
    Schema.isPattern(GGUF_FILE, { message: 'expected a .gguf file' }),
  )
  .annotateKey({ messageMissingKey: 'required' });

/** The tokens of the prompt, those generated and the repetitions of a run, by default. */
export const DEFAULT_SIZE = { p: 512, n: 128, r: 3 } as const;

/** Fields shared by a run and a sweep, as a person writes them. */
export const benchSpecBase = {
  modelPath: ModelPath,
  mmprojPath: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** The draft model for speculative decoding (`-md`): a server run only, llama-bench has no draft flag. */
  draftPath: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** The speculative decoding types (`--spec-type`), separated by commas: a server run only. */
  specType: Schema.NullOr(SpecType).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  profileId: Schema.NullOr(Schema.Int).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  p: int(1, 32_768).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SIZE.p))),
  n: int(1, 4096).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SIZE.n))),
  r: int(1, 20).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SIZE.r))),
  env: LaunchEnv.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  benchArgs: benchArgsField,
};

/** The same fields as they are stored, without their rules. */
export const storedSpecBase = {
  modelPath: Schema.String,
  mmprojPath: Schema.NullOr(Schema.String),
  draftPath: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  specType: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  profileId: Schema.NullOr(Schema.Int),
  p: Schema.Finite,
  n: Schema.Finite,
  r: Schema.Finite,
  env: Schema.Record(Schema.String, Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  benchArgs: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
};

/** A run as a person asks for it (strict), its defaults applied. */
export const BenchSpec = Schema.Struct({
  kind: BenchKind.annotate({ message: '“bench” or “server”' }),
  ...benchSpecBase,
  params: BenchParams.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  serverArgs: serverArgsField,
}).annotate({
  identifier: 'BenchSpec',
  description: 'Strict specification for starting a llama-bench or trial llama-server benchmark run.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type BenchSpec = typeof BenchSpec.Type;
export type BenchSpecInput = typeof BenchSpec.Encoded;

/** A run's spec as it is stored: the fields of `BenchSpec` without its rules. */
export const StoredBenchSpec = Schema.Struct({
  kind: BenchKind,
  ...storedSpecBase,
  params: StoredBenchParams,
  serverArgs: Schema.Array(Schema.String),
}).annotate({
  identifier: 'StoredBenchSpec',
  description: 'Stored specification recorded with a benchmark run.',
}) satisfies Schema.Decoder<BenchSpec>;

/** A pp or tg measure of a run: mean tokens/s, its standard deviation, and the tokens per run. */
export const Measure = Schema.Struct({
  tps: Schema.Finite,
  stddev: Schema.Finite,
  tokens: Schema.Finite,
}).annotate({
  identifier: 'BenchMeasure',
  description: 'Measured prompt processing (pp) or token generation (tg) throughput with standard deviation.',
});
export type Measure = typeof Measure.Type;

/** The machine a run ran on, frozen at its start. */
export const BenchHardware = Schema.Struct({
  cpu: Schema.String,
  gpus: Schema.Array(Schema.Struct({ name: Schema.String, busId: Schema.String, vramTotalBytes: Schema.Finite })),
  build: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'BenchHardware',
  description: 'CPU, GPU inventory and llama.cpp build version captured when a benchmark run started.',
});
export type BenchHardware = typeof BenchHardware.Type;

/** The estimator's verdict on a configuration (`FitVerdict` of `tuning.ts`). */
const Fit = Schema.Literals(['fits', 'tight', 'no']).annotate({
  identifier: 'BenchFitVerdict',
  description: 'Memory estimator verdict recorded when planning a sweep item.',
}) satisfies Schema.Codec<FitVerdict>;

/** A benchmark run, one-off or an item of a sweep. */
export const BenchRun = Schema.Struct({
  id: Schema.Int,
  kind: BenchKind,
  status: BenchStatus,
  spec: StoredBenchSpec,
  command: Schema.String,
  hardware: BenchHardware,
  pp: Schema.NullOr(Measure),
  tg: Schema.NullOr(Measure),
  draftAcceptPct: Schema.NullOr(Schema.Finite),
  vramPeak: Schema.Array(Schema.Struct({ key: Schema.String, name: Schema.String, mib: Schema.Finite })),
  error: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Finite),
  /** Peak read bandwidth of the model's disk during the run (bytes/s), if measured. */
  diskReadPeakBps: Schema.NullOr(Schema.Finite),
  sweepId: Schema.NullOr(Schema.Int),
  /** Label of the item within its sweep (“-ncmoe 8 · -dev CUDA0,CUDA1”). */
  sweepLabel: Schema.NullOr(Schema.String),
  /** The estimator's verdict at planning time. */
  fit: Schema.NullOr(Fit),
  createdAt: Schema.Int,
}).annotate({
  identifier: 'BenchRun',
  description: 'Persisted benchmark run (one-off or sweep item) with measurements, peak VRAM and command line.',
});
export type BenchRun = typeof BenchRun.Type;

export const BenchPhase = Schema.Literals([
  'stopping-server',
  'loading',
  'warmup',
  'prompt',
  'generation',
  'measure',
  'restarting-server',
]).annotate({ identifier: 'BenchPhase', description: 'Current execution phase of an active benchmark run.' });
export type BenchPhase = typeof BenchPhase.Type;

/** The live state of the current run. */
export const BenchLive = Schema.Struct({
  runId: Schema.Int,
  kind: BenchKind,
  phase: BenchPhase,
  step: Schema.NullOr(Schema.Struct({ index: Schema.Int, total: Schema.Int })),
  startedAt: Schema.Int,
  /** The tool's last 20 lines. */
  lines: Schema.Array(Schema.String),
  /** Live loading progress from llama-server's `/models/sse` during a server trial's `loading` phase. */
  loadProgress: Schema.optionalKey(LoadProgress),
}).annotate({ identifier: 'BenchLive', description: 'Live progress snapshot of the currently running benchmark.' });
export type BenchLive = typeof BenchLive.Type;

/** A device of `llama-bench --list-devices`, with what the monitor knows of it. */
export const BenchDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  totalMib: Schema.Finite,
  freeMib: Schema.Finite,
  /** Letters of the id: "CUDA", "Vulkan", "BLAS"… */
  backend: Schema.String,
  /**
   * VRAM used by other processes than the managed llama-server (desktop, another model), from the monitor; the
   * estimator deducts it from the budget. Missing: unknown (card not matched to the monitor, or not read).
   */
  otherUsedMib: Schema.optionalKey(Schema.Finite),
}).annotate({
  identifier: 'BenchDevice',
  description: 'Compute device reported by llama-bench --list-devices, enriched with live VRAM usage in MiB.',
});
export type BenchDevice = typeof BenchDevice.Type;

/**
 * What a profile gives a run: its model, projector, draft model, spec type and id, its flags split into the fields and
 * the rest. (A "draft" of the form here, not a draft model: `draftPath` is the draft model.)
 */
export const BenchDraft = Schema.Struct({
  modelPath: Schema.String,
  mmprojPath: Schema.NullOr(Schema.String),
  draftPath: Schema.NullOr(Schema.String),
  specType: Schema.NullOr(Schema.String),
  profileId: Schema.Int,
  params: StoredBenchParams,
  serverArgs: Schema.Array(Schema.String),
}).annotate({
  identifier: 'BenchDraft',
  description:
    'Benchmark form pre-filled from a saved profile, splitting recognized BenchParams from extra serverArgs.',
});
export type BenchDraft = typeof BenchDraft.Type;

const isOneOf =
  <const L extends ReadonlyArray<string>>(literals: L) =>
  (raw: string): Option.Option<L[number]> =>
    Arr.findFirst(literals, (literal) => literal === raw);

/** A number written in decimal (`-2`, `0.5`, `.5`), if it is one. */
const numberOf = (s: string): Option.Option<number> =>
  /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? Option.some(Number(s)) : Option.none();
/** A non-negative integer written in digits, if it is one. */
const intOf = (s: string): Option.Option<number> => (/^\d+$/.test(s) ? Option.some(Number(s)) : Option.none());
const listOf = (s: string): Array<string> => Arr.filter(Str.split(s, ','), Str.isNonEmpty);
/**
 * The rules of a typed `-ot` value, `a=CUDA0,b=CPU` or one per line. llama-server cuts the value at every `,`, those of a
 * pattern included, keeps the spaces around a rule and refuses an empty one: neither is kept here.
 */
export const overrideRules = (text: string): Array<string> =>
  Arr.filter(Arr.map(Str.split(text, /[,\n]/), Str.trim), Str.isNonEmpty);

/** The flags whose value is a list of tensor overrides: those of the model, then of the draft model. */
const OVERRIDE_FLAGS: ReadonlySet<string> = new Set([
  '-ot',
  '--override-tensor',
  '-otd',
  '--override-tensor-draft',
  '--spec-draft-override-tensor',
]);

/**
 * `args` with each list of tensor overrides in one argument, as llama-server reads it: the rules typed after `, ` or on
 * the next line (`-ot a=CUDA0, b=CPU`) join the first, without spaces around them nor an empty one (#271).
 */
export function joinOverrides(args: ReadonlyArray<string>): Array<string> {
  const out: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    out.push(arg);
    let value = args[i + 1];
    if (Str.includes('=')(arg) || !OVERRIDE_FLAGS.has(flagNameOf(arg)) || value === undefined || isFlag(value))
      continue;
    i++;
    for (let next = args[i + 1]; next !== undefined && !Str.startsWith('-')(next); next = args[i + 1]) {
      if (!/,\s*$/.test(value) && !/^\s*,/.test(next)) break;
      value += next;
      i++;
    }
    const rules = overrideRules(value);
    out.push(rules.length > 0 ? Arr.join(rules, ',') : value);
  }
  return out;
}

/** What llama-server also reads for `on`, `off` and `auto` (`is_truthy`, `is_falsey` and `is_autoy` of its `arg.cpp`). */
const SWITCH: Readonly<Record<string, (typeof FLASH_ATTN)[number]>> = {
  enabled: 'on',
  true: 'on',
  1: 'on',
  disabled: 'off',
  false: 'off',
  0: 'off',
  '-1': 'auto',
};
const switchOf = (raw: string): Option.Option<(typeof FLASH_ATTN)[number]> =>
  Option.orElse(isOneOf(FLASH_ATTN)(raw), () => Rec.get(SWITCH, raw));
/** The numbers llama-server reads as `auto` and `all` layers. */
const NGL_WORDS: Readonly<Record<string, 'auto' | 'all'>> = { '-1': 'auto', '-2': 'all' };

/** Parsed value for a field, or none if unreadable (the flag then stays in `rest`). */
function readValue(key: Key, raw: string): Option.Option<BenchParams[Key]> {
  switch (key) {
    case 'ngl':
      return raw === 'all' || raw === 'auto'
        ? Option.some(raw)
        : Option.orElse(Rec.get(NGL_WORDS, raw), () => intOf(raw));
    case 'ot':
      return Option.some(overrideRules(raw));
    case 'dev':
      return Option.some(listOf(raw));
    case 'ts': {
      // As llama.cpp cuts it (`[,/]+`), the spaces around a number being skipped.
      const parts = Arr.map(Arr.filter(Str.split(raw, /[,/]/), Str.isNonEmpty), (part) => numberOf(Str.trim(part)));
      return Arr.isArrayNonEmpty(parts) ? Option.all(parts) : Option.none();
    }
    case 'sm':
      return isOneOf(SPLIT_MODES)(raw);
    case 'fa':
      return switchOf(raw);
    case 'ctk':
    case 'ctv':
      return isOneOf(CACHE_TYPES)(raw);
    default:
      return intOf(raw);
  }
}

/** Splits a llama-server profile's args: flags covered by a field, and the rest in their original order. */
export function paramsFromServerArgs(args: ReadonlyArray<string>): { params: BenchParams; rest: Array<string> } {
  const params: { -readonly [K in Key]?: BenchParams[K] } = {};
  const rest: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    const eq = Option.getOrElse(Str.indexOf('=')(arg), () => -1);
    const flag = Str.startsWith('-')(arg) && eq > 0 ? Str.slice(0, eq)(arg) : arg;
    const field = BY_FLAG.get(flagNameOf(flag));
    if (field === undefined) {
      rest.push(arg);
      continue;
    }
    let raw: string | undefined;
    const taken: Array<string> = [arg];
    if (eq > 0 && flag !== arg) raw = Str.slice(eq + 1)(arg);
    else if (field.key === 'fa') {
      // -fa without a value (old form) = on.
      const next = args[i + 1];
      if (next !== undefined && Option.isSome(switchOf(next))) {
        raw = next;
        taken.push(next);
        i++;
      } else raw = 'on';
    } else if (i + 1 < args.length) {
      raw = args[++i] ?? '';
      taken.push(raw);
    }
    const value = raw === undefined ? Option.none() : readValue(field.key, raw);
    if (raw === undefined || Option.isNone(value)) {
      rest.push(...taken);
      continue;
    }
    // Each `-ot` adds its rules (`readValue` reads them by `overrideRules`)
    if (field.key === 'ot') params.ot = [...(params.ot ?? []), ...overrideRules(raw)];
    else (params as Record<string, unknown>)[field.key] = value.value;
  }
  return { params, rest };
}

/** The context size set by a profile's args (`-c`, `--ctx-size`, `=` form); undefined when absent or invalid. */
export function ctxFromArgs(args: ReadonlyArray<string>): number | undefined {
  let out: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    let raw: string | undefined;
    if (!Arr.contains(['-c', '--ctx-size'], flagNameOf(arg))) continue;
    if (Str.includes('=')(arg)) raw = Arr.join(Arr.drop(Str.split(arg, '='), 1), '=');
    else raw = args[++i];
    if (raw === undefined) continue;
    const n = Number(raw);
    out = Number.isInteger(n) && n > 0 ? n : undefined;
  }
  return out;
}

/** `args` with `-c <ctx>` appended when they set no context: llama-server would otherwise allocate the model's full one. */
export const withCtx: {
  (ctx: number | null | undefined): (args: ReadonlyArray<string>) => ReadonlyArray<string>;
  (args: ReadonlyArray<string>, ctx: number | null | undefined): ReadonlyArray<string>;
} = dual(2, (args: ReadonlyArray<string>, ctx: number | null | undefined): ReadonlyArray<string> =>
  Predicate.isNumber(ctx) && ctx !== 0 && !Number.isNaN(ctx) && ctxFromArgs(args) === undefined
    ? [...args, '-c', String(ctx)]
    : args,
);

/** `args` with a context of at least `ctx`: a `-c` that is smaller, missing or invalid is replaced. */
export const withMinCtx: {
  (ctx: number): (args: ReadonlyArray<string>) => ReadonlyArray<string>;
  (args: ReadonlyArray<string>, ctx: number): ReadonlyArray<string>;
} = dual(2, (args: ReadonlyArray<string>, ctx: number): ReadonlyArray<string> => {
  if ((ctxFromArgs(args) ?? 0) >= ctx) return args;
  const kept: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (!Arr.contains(['-c', '--ctx-size'], flagNameOf(arg))) kept.push(arg);
    else if (!Str.includes('=')(arg)) i++;
  }
  return [...kept, '-c', String(ctx)];
});

/** One field's value as the tool's flag value, none when the tool's default applies. */
function flagValue(key: Key, value: NonNullable<BenchParams[Key]>, tool: BenchKind): Option.Option<string> {
  if (key === 'ngl' && value === 'auto') return Option.none();
  if (Arr.isArray(value)) {
    if (!Arr.isArrayNonEmpty(value)) return Option.none();
    const parts = Arr.map(value, String);
    if (key === 'ot') return Option.some(Arr.join(parts, tool === 'bench' ? ';' : ','));
    return Option.some(Arr.join(parts, tool === 'bench' ? '/' : ','));
  }
  if (key === 'ngl' && value === 'all') return Option.some(tool === 'bench' ? '999' : 'all');
  return Option.some(String(value));
}

function toArgs(p: BenchParams, tool: BenchKind): Array<string> {
  return Arr.flatMap(FIELD_ORDER, (key) => {
    const value = p[key];
    if (value === undefined) return [];
    return Option.match(flagValue(key, value, tool), { onNone: () => [], onSome: (s) => [paramFlag(key), s] });
  });
}

/** The fields as llama-server flags (`,` between values). */
export const serverArgs = (p: BenchParams): Array<string> => toArgs(p, 'server');
/** The fields as llama-bench flags (`/` for -dev and -ts, `;` for -ot). */
export const benchArgs = (p: BenchParams): Array<string> => toArgs(p, 'bench');

/**
 * A speculative flag (#30): `--spec-type`, `--spec-draft-n-max`…, `--draft-p-min`, or a flag of the draft model
 * (`--model-draft`, `--cache-type-k-draft`…). A short name says nothing: the catalogue gives the long one, and these
 * three are known without it.
 */
const isSpeculative = (flag: string): boolean =>
  /^--(?:spec|draft)-|^--draft$|^--.+-draft$/.test(flag) || Arr.contains(['-md', '-ngld', '-devd'], flag);
const IGNORED: ReadonlyArray<{ readonly test: (flag: string) => boolean; readonly why: string }> = [
  { test: (f) => f === '-c' || f === '--ctx-size', why: 'context not allocated' },
  { test: isSpeculative, why: 'speculative decoding not measured' },
  { test: (f) => f === '-cmoe' || f === '--cpu-moe', why: 'use -ncmoe' },
  { test: Str.startsWith('--moe-cache-'), why: 'MoE cache of llama-server only' },
  { test: (f) => f === '-np' || f === '--parallel', why: 'parallel slots' },
];

/**
 * Profile flags that change speed or memory and that llama-bench does not reproduce. `namesOf` gives every name of a
 * flag, from the catalogue of the build; without it a flag is known by the name it is written with.
 */
export function ignoredByBench(options: {
  readonly args: ReadonlyArray<string>;
  readonly namesOf?: ((flag: string) => ReadonlyArray<string>) | undefined;
}): Array<{ flag: string; why: string }> {
  const { args, namesOf = Arr.of } = options;
  return Arr.flatMap(args, (arg) => {
    if (!Str.startsWith('-')(arg)) return [];
    const flag = flagNameOf(arg);
    const names = namesOf(flag);
    return Option.match(
      Arr.findFirst(IGNORED, (ignored) => Arr.some(names, ignored.test)),
      { onNone: () => [], onSome: ({ why }) => [{ flag, why }] },
    );
  });
}
