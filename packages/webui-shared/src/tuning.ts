import { Array as Arr, Option, Order, Schema, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { BenchDevice, BenchParams, CACHE_TYPES } from './bench.ts';
import { CpuInfo } from './monitor.ts';
import { SweepSpace } from './space.ts';

export const PRESET_IDS = ['chat', 'agent', 'context', 'fit', 'big'] as const;
export const PresetId = Schema.Literals(PRESET_IDS).annotate({
  description: 'Tuning preset objective: chat, agent, context, fit or big.',
});
export type PresetId = typeof PresetId.Type;

export interface Preset {
  readonly id: PresetId;
  readonly label: string;
  /** One-line explanation. */
  readonly hint: string;
  /** Target context; Infinity = the largest that fits. */
  readonly ctxTarget: number;
  /** The estimate never goes below this. */
  readonly ctxMin: number;
  readonly kvPreferred: 'f16' | 'q8_0';
  readonly ub: number;
  /** Higher = better. */
  readonly score: (r: { readonly ppTps: number; readonly tgTps: number; readonly ctx: number }) => number;
}

export const PRESETS: ReadonlyArray<Preset> = [
  {
    id: 'chat',
    label: 'Responsive chat',
    hint: 'generation throughput first, 32k context',
    ctxTarget: 32768,
    ctxMin: 8192,
    kvPreferred: 'f16',
    ub: 512,
    score: (r) => r.tgTps,
  },
  {
    id: 'agent',
    label: 'Agent & RAG',
    hint: 'long prompts: prompt processing and generation',
    ctxTarget: 65536,
    ctxMin: 16384,
    kvPreferred: 'q8_0',
    ub: 2048,
    score: (r) => 0.6 * r.ppTps + 0.4 * r.tgTps,
  },
  {
    id: 'context',
    label: 'Max context',
    hint: 'the largest context that fits, then generation',
    ctxTarget: Number.POSITIVE_INFINITY,
    ctxMin: 8192,
    kvPreferred: 'q8_0',
    ub: 512,
    score: (r) => r.ctx * 1e6 + r.tgTps,
  },
  {
    id: 'fit',
    label: 'Make the model fit',
    hint: 'get it to start and reply, even slowly',
    ctxTarget: 8192,
    ctxMin: 8192,
    kvPreferred: 'q8_0',
    ub: 512,
    score: (r) => r.tgTps,
  },
  {
    id: 'big',
    label: '100 GB model',
    hint: 'MoE experts in RAM, attention and norms on all cards',
    ctxTarget: 32768,
    ctxMin: 8192,
    kvPreferred: 'q8_0',
    ub: 512,
    score: (r) => r.tgTps,
  },
];

/** The preset of an id (every id of `PresetId` has one). */
export const presetOf = (id: PresetId): Preset =>
  Option.getOrThrowWith(
    Arr.findFirst(PRESETS, (p) => p.id === id),
    () => new Error(`unknown preset: ${id}`),
  );

/** llama-bench's relative measurement noise (J5: pp ±8–15% from run to run, tg < 1%). Below it, two configs are a tie. */
export const NOISE = { pp: 0.1, tg: 0.02 } as const;

export const FitVerdict = Schema.Literals(['fits', 'tight', 'no']).annotate({
  identifier: 'FitVerdict',
  description: 'Memory fit verdict: fits comfortably, tight margin, or exceeds VRAM/RAM budget (no).',
});
export type FitVerdict = typeof FitVerdict.Type;

export const DeviceBudget = Schema.Struct({
  device: Schema.String,
  /** Estimated bytes on the device. */
  bytes: Schema.Finite,
  /** Usable: total minus the margin (CUDA context, fragmentation) and minus `otherBytes`. */
  budget: Schema.Finite,
  totalBytes: Schema.Finite,
  /** VRAM held by other processes than the managed llama-server; missing or 0 when unknown. */
  otherBytes: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: 'DeviceBudget', description: 'Estimated memory allocation and usable budget on one GPU.' });
export type DeviceBudget = typeof DeviceBudget.Type;

export const Fit = Schema.Struct({
  verdict: FitVerdict,
  vram: Schema.Array(DeviceBudget),
  ramBytes: Schema.Finite,
  ramAvailableBytes: Schema.Finite,
  reason: Schema.NullOr(Schema.String),
}).annotate({ identifier: 'Fit', description: 'Estimated per-GPU VRAM and host RAM footprint for a configuration.' });
export type Fit = typeof Fit.Type;

/** What the estimator plans on: the devices llama-bench lists, with their live memory, the CPU and the RAM. */
export const TuningHardware = Schema.Struct({
  devices: Schema.Array(BenchDevice),
  /** Why the device list is not trusted (`--list-devices` crashed…): `devices` is then the last good list, or empty. */
  devicesError: Schema.NullOr(Schema.String),
  cpu: CpuInfo,
  ramTotalBytes: Schema.Finite,
  ramAvailableBytes: Schema.Finite,
}).annotate({
  identifier: 'TuningHardware',
  description:
    'Hardware inventory used by the tuning estimator: llama-bench devices with live free VRAM, CPU and host RAM.',
});
export type TuningHardware = typeof TuningHardware.Type;

export const Recommendation = Schema.Struct({ flag: Schema.String, value: Schema.String, why: Schema.String }).annotate(
  {
    identifier: 'Recommendation',
    description: 'One recommended llama-server flag with its value and rationale.',
  },
);
export type Recommendation = typeof Recommendation.Type;

export const Estimate = Schema.Struct({
  ok: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  preset: PresetId,
  params: BenchParams,
  ctx: Schema.Int,
  /** K cache type of the configuration (pinned `ctk` included). */
  kv: Schema.Literals(CACHE_TYPES),
  /** serverArgs(params) (-t, -b and -ub included), then -c, --fit off, and --load-mode mmap+mlock and --numa when relevant. */
  serverArgs: Schema.Array(Schema.String),
  rows: Schema.Array(Recommendation),
  fit: Fit,
  /** What exceeds the available RAM (re-read from disk through mmap). */
  ramOverflowBytes: Schema.Finite,
  /** Bytes read from disk per generated token when RAM overflows (0 otherwise). */
  diskReadBytesPerToken: Schema.Finite,
  warnings: Schema.Array(Schema.String),
  space: SweepSpace.annotateKey({ description: "The preset's search space around the recommendation." }),
}).annotate({
  identifier: 'Estimate',
  description: 'Recommended llama-server configuration, memory fit breakdown and RAM overflow projection.',
});
export type Estimate = typeof Estimate.Type;

export const PlanItem = Schema.Struct({ params: BenchParams, label: Schema.String, fit: Fit }).annotate({
  identifier: 'PlanItem',
  description: 'One candidate combination produced by planning a sweep with its memory fit verdict.',
});
export type PlanItem = typeof PlanItem.Type;

export const PlanResult = Schema.Struct({
  items: Schema.Array(PlanItem),
  /** Combinations dropped because they do not fit. */
  excluded: Schema.Int,
  /** (-dev, -ts) pairs discarded for unequal lengths. */
  droppedTs: Schema.Int,
  estimatedSeconds: Schema.Int,
}).annotate({
  identifier: 'PlanResult',
  description: 'Expanded sweep combinations, exclusion counters and estimated run time.',
});
export type PlanResult = typeof PlanResult.Type;

export const CheckState = Schema.Literals(['ok', 'warn', 'unknown', 'na']).annotate({
  identifier: 'CheckState',
  description: 'Outcome of a system tuning check.',
});
export type CheckState = typeof CheckState.Type;
export const CheckFamily = Schema.Literals(['nvidia', 'amd', 'cpu', 'build', 'kernel']).annotate({
  identifier: 'CheckFamily',
  description: 'Subsystem audited by a tuning check.',
});
export type CheckFamily = typeof CheckFamily.Type;

export const Check = Schema.Struct({
  /** Stable: "nvidia.persistence.<busId>", "cpu.governor"… */
  id: Schema.String,
  family: CheckFamily,
  label: Schema.String,
  state: CheckState,
  detail: Schema.String,
  /** The exact command to run, if there is one. */
  command: Schema.optionalKey(Schema.String),
  persistence: Schema.optionalKey(Schema.Literals(['session', 'permanent'])),
  impact: Schema.String,
}).annotate({ identifier: 'Check', description: 'One hardware, kernel or build diagnostic check.' });
export type Check = typeof Check.Type;

/**
 * Checks that make sense on the first-run checklist: those that need neither a model (memory estimate, model disk)
 * nor a running server (PCIe link under load, `system_info` log line).
 */
const NEEDS_MODEL_OR_SERVER = [
  /^cpu\.(memlock|swappiness)$/,
  /^kernel\.(disk|disk-speed|swap)$/,
  /^(nvidia|amd)\.pcie\./,
  /^build\.simd$/,
];

export const isSetupCheck = (id: string): boolean => !Arr.some(NEEDS_MODEL_OR_SERVER, (re) => re.test(id));

export const CheckSummary = Schema.Struct({
  warn: Schema.Int,
  ok: Schema.Int,
  unknown: Schema.Int,
  na: Schema.Int,
}).annotate({
  identifier: 'CheckSummary',
  description: 'Counts of tuning checks per state.',
});
export type CheckSummary = typeof CheckSummary.Type;

export const ChecksReport = Schema.Struct({
  checks: Schema.Array(Check),
  summary: CheckSummary,
  at: Schema.Int,
}).annotate({
  identifier: 'ChecksReport',
  description: 'Full host and build diagnostic report produced by GET /api/tuning/checks.',
});
export type ChecksReport = typeof ChecksReport.Type;

export const DiskSpeed = Schema.Struct({
  bytesPerSec: Schema.Finite,
  sampledBytes: Schema.Int,
  path: Schema.String,
  at: Schema.Int,
}).annotate({
  identifier: 'DiskSpeed',
  description: 'Sequential disk read measurement on a GGUF file in bytes/s.',
});
export type DiskSpeed = typeof DiskSpeed.Type;

/** A non-empty path, as the tuning requests take it. */
const ModelPath = Schema.String.check(Schema.isMinLength(1, { message: 'cannot be empty' }));

/** `POST /api/tuning/estimate` (strict). */
export const EstimateRequest = Schema.Struct({
  modelPath: ModelPath,
  mmprojPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  draftPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  preset: PresetId,
  pinned: Schema.optionalKey(BenchParams),
  ctx: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(512, { message: 'at least 512' }),
      Schema.isLessThanOrEqualTo(10_000_000, { message: 'at most 10000000' }),
    ),
  ),
}).annotate({
  identifier: 'EstimateRequest',
  description: 'Strict payload to estimate a recommended configuration for a GGUF model and preset.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type EstimateRequest = typeof EstimateRequest.Type;

/** `POST /api/tuning/disk-speed` (strict). */
export const DiskSpeedRequest = Schema.Struct({ modelPath: ModelPath }).annotate({
  identifier: 'DiskSpeedRequest',
  description: 'Strict payload specifying the GGUF file to benchmark for sequential read throughput.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});

/**
 * Native backends first: a card seen by several backends is kept on the best ranked one (CUDA, then ROCm and the
 * other vendor APIs), the Vulkan copy is a `duplicate`.
 */
const BACKEND_RANK: Readonly<Record<string, number>> = { CUDA: 0, ROCm: 1, HIP: 1, MUSA: 1, SYCL: 1, Vulkan: 2 };
const rankOf = (backend: string): number => BACKEND_RANK[backend] ?? 3;
/** Vulkan appends the driver: “AMD Radeon RX 9070 XT (RADV GFX1201)”. */
export const baseName = (name: string): string =>
  Str.trim(Str.replace(/\s*\((RADV|AMDVLK|NVK|ANV)[^)]*\)\s*$/i, '')(name));

/**
 * Role of a `--list-devices` device: a dedicated card (`gpu`), the copy of a card already seen through a native
 * backend (`duplicate`: Vulkan next to CUDA or ROCm), an iGPU sharing the RAM (`integrated`) or the host (BLAS, CPU).
 * iGPUs: Vulkan names them after the processor (“AMD Ryzen 5 9600X 6-Core Processor”), ROCm “AMD Radeon Graphics”,
 * with no model number (the desktop Ryzen iGPU; the large APUs, “Radeon 8060S Graphics”, stay usable GPUs).
 */
export type DeviceRole = 'gpu' | 'duplicate' | 'integrated' | 'host';

export const deviceRole: {
  (all: ReadonlyArray<BenchDevice>): (d: BenchDevice) => DeviceRole;
  (d: BenchDevice, all: ReadonlyArray<BenchDevice>): DeviceRole;
} = dual(2, (d: BenchDevice, all: ReadonlyArray<BenchDevice>): DeviceRole => {
  if (d.backend === 'BLAS' || d.backend === 'CPU' || d.totalMib <= 0) return 'host';
  const name = baseName(d.name);
  if (/processor|\bAPU\b/i.test(name) || /^AMD Radeon(\(TM\))? Graphics$/i.test(name)) return 'integrated';
  const rank = rankOf(d.backend);
  if (Arr.some(all, (o) => rankOf(o.backend) < rank && o.totalMib > 0 && baseName(o.name) === name)) return 'duplicate';
  return 'gpu';
});

/** Badge shown next to a device that the estimator does not offer (none for a dedicated card). */
export const DEVICE_ROLE_BADGE = { gpu: null, duplicate: 'duplicate', integrated: 'iGPU', host: 'host' } as const;

/** The dedicated cards, in `--list-devices` order: what a missing `-dev` means for the estimate. */
export const gpuDevices = (all: ReadonlyArray<BenchDevice>): Array<BenchDevice> =>
  Arr.filter(all, (d) => deviceRole(d, all) === 'gpu');

/**
 * `n - span`… `n + span` by `step`: negatives dropped, duplicates removed. Nothing when `step` is not above 0; the
 * caller bounds the count (`2 * span / step + 1` values).
 */
export const around = (o: { readonly n: number; readonly step: number; readonly span: number }): Array<number> => {
  if (!(o.step > 0) || !(o.span >= 0)) return [];
  const count = Math.floor((2 * o.span) / o.step) + 1;
  return Arr.dedupe(
    Arr.filter(
      Arr.makeBy(count, (i) => o.n - o.span + i * o.step),
      (x) => x >= 0,
    ),
  );
};

/**
 * The card sets worth comparing: `current`, every dedicated card, the CUDA ones, the largest alone (an empty set and
 * `none` left out, each set once); none when fewer than two differ.
 */
export const deviceSets = (o: {
  readonly current: ReadonlyArray<string>;
  readonly gpus: ReadonlyArray<Pick<BenchDevice, 'id' | 'backend' | 'totalMib'>>;
}): Array<Array<string>> => {
  type Gpu = (typeof o.gpus)[number];
  const ids = (ds: ReadonlyArray<Gpu>): Array<string> => Arr.map(ds, (d) => d.id);
  const biggest = Arr.head(Arr.sort(o.gpus, Order.flip(Order.mapInput(Order.Number, (d: Gpu) => d.totalMib))));
  const sets = Arr.dedupeWith(
    Arr.filter(
      [
        [...o.current],
        ids(o.gpus),
        ids(Arr.filter(o.gpus, (d) => d.backend === 'CUDA')),
        Option.match(biggest, { onNone: () => [], onSome: (b) => [b.id] }),
      ],
      (set) => set.length > 0 && set[0] !== 'none',
    ),
    (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => Arr.join(a, ',') === Arr.join(b, ','),
  );
  return sets.length > 1 ? sets : [];
};

/** Space suggested around the recommendation: neighboring -ncmoe (MoE), GPU sets, -ub for the agent preset. */
export const suggestedSpace: {
  (hw: TuningHardware, preset: PresetId): (e: Estimate) => SweepSpace;
  (e: Estimate, hw: TuningHardware, preset: PresetId): SweepSpace;
} = dual(3, (e: Estimate, hw: TuningHardware, preset: PresetId): SweepSpace => {
  const space: { -readonly [K in keyof SweepSpace]: SweepSpace[K] } = {};
  const n = e.params.ncmoe;
  if (n !== undefined && n > 0) space.ncmoe = around({ n, step: 4, span: 8 });
  const dev = deviceSets({ current: e.params.dev ?? [], gpus: gpuDevices(hw.devices) });
  if (dev.length > 0) space.dev = dev;
  if (preset === 'agent') space.ub = [512, 2048];
  return space;
});
