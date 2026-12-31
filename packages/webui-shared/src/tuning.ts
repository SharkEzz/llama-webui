import { Array as Arr, Option, Schema, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { BenchDevice, BenchParams, CACHE_TYPES } from './bench.ts';
import { CpuInfo } from './monitor.ts';

/** The share of a device's budget a placement may take before it is called tight. */
export const FIT_RATIO = 0.95;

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
  /** What the MoE cache takes of the budget that `bytes` leaves (`Estimate.moeCache`): copies of the experts in RAM. */
  cacheBytes: Schema.optionalKey(Schema.Finite),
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

/**
 * What makes llama-server keep every expert in RAM and copy the most used ones to the cards, in the VRAM left. With
 * `-cmoe`, a cache it cannot set up leaves a model that still loads; without it, the whole model would go to the cards.
 */
export const MOE_CACHE_ARGS: ReadonlyArray<string> = ['-cmoe', '--moe-cache-fit'];

/**
 * The parameters given beside `MOE_CACHE_ARGS`: no `-ncmoe`, and `-b` and `-ub` only when they are `pinned`, for
 * llama-server to pick them.
 */
export const moeCacheParams = (from: { readonly params: BenchParams; readonly pinned: BenchParams }): BenchParams => {
  const { ncmoe: _ncmoe, b: _b, ub: _ub, ...rest } = from.params;
  const { b, ub } = from.pinned;
  return { ...rest, ...(b === undefined ? {} : { b }), ...(ub === undefined ? {} : { ub }) };
};

export const Estimate = Schema.Struct({
  ok: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  preset: PresetId,
  params: BenchParams,
  /** Layers of the model: a larger `-ncmoe` changes nothing. */
  layers: Schema.Int,
  ctx: Schema.Int,
  /** K cache type of the configuration (pinned `ctk` included). */
  kv: Schema.Literals(CACHE_TYPES),
  /**
   * Whether `serverArgs` keep the experts in RAM behind a cache on the cards (`MOE_CACHE_ARGS`) in place of `-ncmoe`,
   * which `params` hold either way: llama-bench has no such cache. null when there is no choice: every expert fits on
   * the cards, `-ncmoe` or `-ot` is pinned, or the llama.cpp build does not know the flag.
   */
  moeCache: Schema.NullOr(Schema.Boolean),
  /** serverArgs(params) (-t, -b and -ub included), then -c, --fit off, and --load-mode mmap+mlock and --numa when relevant. */
  serverArgs: Schema.Array(Schema.String),
  rows: Schema.Array(Recommendation),
  fit: Fit,
  /** What exceeds the available RAM (re-read from disk through mmap). */
  ramOverflowBytes: Schema.Finite,
  /** Bytes read from disk per generated token when RAM overflows (0 otherwise). */
  diskReadBytesPerToken: Schema.Finite,
  warnings: Schema.Array(Schema.String),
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
  /**
   * Whether the experts in RAM go behind the MoE cache of llama-server (true) or are placed by `-ncmoe` (false); when
   * missing, the cache is used if llama-server can lock every expert in RAM.
   */
  moeCache: Schema.optionalKey(Schema.Boolean),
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
 * with no model number (the desktop Ryzen iGPU). One with a model number (`isMobileIgpu`) is `integrated` beside a
 * dedicated card only: alone, it is the GPU of the machine. The large APUs (“Radeon 8060S Graphics”) are always one.
 */
export type DeviceRole = 'gpu' | 'duplicate' | 'integrated' | 'host';

/** An iGPU by its name alone, whatever the other devices. */
const isDesktopIgpu = (name: string): boolean =>
  /processor|\bAPU\b/i.test(name) || /^AMD Radeon(\(TM\))? Graphics$/i.test(name);

/**
 * An iGPU whose name carries a model: every Intel GPU (“Intel(R) UHD Graphics 770”, “Intel(R) Arc(tm) Graphics (MTL)”)
 * but the cards (“Arc(tm) A770”, “Arc(tm) Pro B60”, “Iris(R) Xe MAX”, “Data Center GPU”; the B370 and B390 are iGPUs), the laptop Radeons (“Radeon
 * 780M Graphics”: three digits and an M, where a card says RX) and the Vega of the first Ryzen (3 to 11 units).
 */
const isMobileIgpu = (name: string): boolean =>
  (/\bIntel\b/i.test(name) && !/\bArc\b.*\b(?!B3[79]0)[AB]\d{2,3}[A-Z]?\b|\bMAX\b|\bData Center\b/i.test(name)) ||
  /\bRadeon(\(TM\))? \d{3}M\b/i.test(name) ||
  /\bVega ([3-9]|1[01])\b/i.test(name);

const isHost = (d: BenchDevice): boolean => d.backend === 'BLAS' || d.backend === 'CPU' || d.totalMib <= 0;

/** A card with its own memory, as far as its name tells. */
const isDedicated = (d: BenchDevice): boolean => {
  const name = baseName(d.name);
  return !isHost(d) && !isDesktopIgpu(name) && !isMobileIgpu(name);
};

export const deviceRole: {
  (all: ReadonlyArray<BenchDevice>): (d: BenchDevice) => DeviceRole;
  (d: BenchDevice, all: ReadonlyArray<BenchDevice>): DeviceRole;
} = dual(2, (d: BenchDevice, all: ReadonlyArray<BenchDevice>): DeviceRole => {
  if (isHost(d)) return 'host';
  const name = baseName(d.name);
  if (isDesktopIgpu(name) || (isMobileIgpu(name) && Arr.some(all, isDedicated))) return 'integrated';
  const rank = rankOf(d.backend);
  if (Arr.some(all, (o) => rankOf(o.backend) < rank && o.totalMib > 0 && baseName(o.name) === name)) return 'duplicate';
  return 'gpu';
});

/** Badge shown next to a device that the estimator does not offer (none for a dedicated card). */
export const DEVICE_ROLE_BADGE = { gpu: null, duplicate: 'duplicate', integrated: 'iGPU', host: 'host' } as const;

/** The dedicated cards, in `--list-devices` order: what a missing `-dev` means for the estimate. */
export const gpuDevices = (all: ReadonlyArray<BenchDevice>): Array<BenchDevice> =>
  Arr.filter(all, (d) => deviceRole(d, all) === 'gpu');
