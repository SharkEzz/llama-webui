import type { BenchParams, BenchRun, Measure } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import type { EstimateInput } from '../tuning/estimate.ts';
import { benchSpec, NO_HARDWARE } from './bench.ts';
import { fakeModel, hw3 } from './tuning.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

type CaseInput = Omit<EstimateInput, 'preset' | 'objective'>;

/** A case's input: the machine of `hw3()`, no projector and no draft unless `o` says otherwise. */
const input = (o: Partial<CaseInput> & Pick<CaseInput, 'model'>): CaseInput => ({
  hw: hw3(),
  mmprojBytes: 0,
  draftBytes: 0,
  ...o,
});

const only = (...ids: ReadonlyArray<string>) => ({
  ...hw3(),
  devices: hw3().devices.filter((d) => ids.includes(d.id)),
});

const dense36 = fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB });
const moe48 = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB });
const draftPinned: BenchParams = { ngl: 'all', dev: ['CUDA0', 'CUDA1'], ts: [1, 1], fa: 'on', ctk: 'q8_0', ub: 512 };
/** The first card's headroom in the draft test's estimate without a draft (`budget - bytes` of its first card). */
const DRAFT_HEADROOM = 12488466759.68;
const f8: BenchParams = { fa: 'on', ctk: 'f8_e4m3', ctv: 'f8_e4m3' };
const kv32 = { ...fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB }), headCountKv: Arr.replicate(32, 36) };

/**
 * The inputs of the estimator's tests (`app/server/tuning/estimate.test.ts`), one per call (the next calls of a test
 * named `· 2`, `· 3`), without the preset they pass, and four machines those tests lack. The parity test runs each one
 * under every preset.
 */
export const TUNING_CASES: ReadonlyArray<{ readonly name: string; readonly input: CaseInput }> = [
  {
    name: 'a draft model takes its size on the first card (#174)',
    input: input({ model: dense36, pinned: draftPinned, ctx: 8192, draftBytes: 0 }),
  },
  {
    name: 'a draft model takes its size on the first card (#174) · 2',
    input: input({ model: dense36, pinned: draftPinned, ctx: 8192, draftBytes: 2 * GiB }),
  },
  {
    name: 'a draft model takes its size on the first card (#174) · 3',
    input: input({ model: dense36, pinned: draftPinned, ctx: 8192, draftBytes: DRAFT_HEADROOM }),
  },
  {
    name: 'a draft model takes its size on the first card (#174) · 4',
    input: input({ model: dense36, pinned: draftPinned, ctx: 8192, draftBytes: DRAFT_HEADROOM + MiB }),
  },
  {
    name: 'the big preset puts experts on the CPU and uses the three cards',
    input: input({
      model: fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 2.1 * GiB, otherBytesPerLayer: 100 * MiB }),
    }),
  },
  { name: 'a dense model that fits on one card gets -ngl all and one CUDA device', input: input({ model: dense36 }) },
  { name: 'a MoE that overflows one card is split before its experts go to RAM', input: input({ model: moe48 }) },
  {
    name: 'pinned values are kept, and -ncmoe on a dense model warns',
    input: input({ model: fakeModel({ layers: 36 }), pinned: { ncmoe: 4, dev: ['CUDA1'] } }),
  },
  {
    name: 'a CUDA pair with margin beats a single card at the limit, and the AMD card alone comes after the CUDA pair',
    input: input({ model: fakeModel({ layers: 36, otherBytesPerLayer: 310 * MiB }) }),
  },
  {
    name: 'a CUDA pair with margin beats a single card at the limit, and the AMD card alone comes after the CUDA pair · 2',
    input: input({ model: fakeModel({ layers: 36, otherBytesPerLayer: 325 * MiB }) }),
  },
  {
    name: 'pinned -fa and -ctk show up in the rows and the kv field, not the searched values (#36)',
    input: input({ model: dense36, pinned: { fa: 'auto', ctk: 'q4_0' } }),
  },
  {
    name: 'an -ot rule to an unknown device is reported and does not fit (#36)',
    input: input({ model: moe48, pinned: { ot: ['exps=CUDA7'] } }),
  },
  {
    name: 'when nothing fits because of RAM, the reason names RAM, not the all-GPU fallback (#25)',
    input: input({
      model: fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 1.5 * GiB, otherBytesPerLayer: 50 * MiB }),
      hw: hw3({ ramAvailableGiB: 10 }),
    }),
  },
  {
    name: 'with -fa off, an f8_e4m3 cache keeps the model on a CUDA card where f16 does not fit',
    input: input({
      model: fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB }),
      ctx: 131072,
      pinned: { fa: 'off', dev: ['CUDA0'] },
    }),
  },
  {
    name: 'with -fa off, the estimator never picks f8_e4m3 on a Vulkan card',
    input: input({
      model: fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB }),
      ctx: 131072,
      pinned: { fa: 'off', dev: ['Vulkan3'] },
    }),
  },
  {
    name: 'with -fa off and the largest context, f8_e4m3 only wins when f16 cannot reach the model context',
    input: input({ model: fakeModel({ layers: 36 }), pinned: { fa: 'off', dev: ['CUDA0'] } }),
  },
  {
    name: 'with -fa off and the largest context, f8_e4m3 only wins when f16 cannot reach the model context · 2',
    input: input({ model: kv32, pinned: { fa: 'off', dev: ['CUDA0'], ctk: 'f16', ctv: 'f16' } }),
  },
  {
    name: 'with -fa off and the largest context, f8_e4m3 only wins when f16 cannot reach the model context · 3',
    input: input({ model: kv32, pinned: { fa: 'off', dev: ['CUDA0'] } }),
  },
  {
    name: 'a pinned f8_e4m3 cache is not called quantized and warns on a Vulkan card',
    input: input({ model: dense36, pinned: { ...f8, dev: ['CUDA0'] } }),
  },
  {
    name: 'a pinned f8_e4m3 cache is not called quantized and warns on a Vulkan card · 2',
    input: input({ model: dense36, pinned: { ...f8, dev: ['Vulkan3'] } }),
  },
  {
    name: 'a partial offload with RAM to spare recommends --load-mode mmap+mlock and warns of slow generation',
    input: input({ model: fakeModel({ layers: 60, otherBytesPerLayer: 500 * MiB }), pinned: { dev: ['CUDA0'] } }),
  },
  {
    name: 'several NUMA nodes add --numa distribute',
    input: input({ model: dense36, hw: { ...hw3(), cpu: { ...hw3().cpu, numaNodes: 2 } } }),
  },
  { name: 'several NUMA nodes add --numa distribute · 2', input: input({ model: dense36 }) },
  { name: 'without a GPU, everything runs in RAM', input: input({ model: dense36, hw: only('BLAS') }) },
  { name: 'a pinned context of 0 counts as none', input: input({ model: dense36, ctx: 0 }) },
  { name: 'a pinned context of 0 counts as none · 2', input: input({ model: dense36 }) },
  // The machines the tests lack
  { name: 'one CUDA card and the host', input: input({ model: fakeModel({ layers: 36 }), hw: only('CUDA0', 'BLAS') }) },
  { name: 'no device at all', input: input({ model: fakeModel({ layers: 36 }), hw: only() }) },
  { name: 'the host only', input: input({ model: fakeModel({ layers: 36 }), hw: only('BLAS') }) },
  {
    name: 'a large MoE with 8 GiB of RAM available',
    input: input({
      model: fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 2.1 * GiB }),
      hw: hw3({ ramAvailableGiB: 8 }),
    }),
  },
];

const measure = (tps: number): Measure => ({ tps, stddev: 0, tokens: 1 });

/** A llama-bench run of `/m/a.gguf`: its pp and tg when it succeeded. */
const benchRun = (id: number, status: BenchRun['status'], pp: number | null, tg: number | null): BenchRun => ({
  id,
  kind: 'bench',
  status,
  spec: benchSpec(),
  command: 'llama-bench',
  hardware: NO_HARDWARE,
  pp: pp === null ? null : measure(pp),
  tg: tg === null ? null : measure(tg),
  draftAcceptPct: null,
  vramPeak: [],
  error: status === 'ok' ? null : 'failed',
  durationMs: null,
  diskReadPeakBps: null,
  sweepId: null,
  sweepLabel: null,
  fit: null,
  createdAt: 0,
});

/** Eight runs to rank: close ones (ties), one ahead on pp, one on tg, a copy, a failure and a near-zero one. */
export const RANKING_RUNS: ReadonlyArray<BenchRun> = [
  benchRun(1, 'ok', 1000, 50),
  benchRun(2, 'ok', 1005, 49.5),
  benchRun(3, 'ok', 800, 52),
  benchRun(4, 'ok', 1500, 30),
  benchRun(5, 'ok', 990, 50),
  benchRun(6, 'ok', 1000, 50),
  benchRun(7, 'failed', null, null),
  benchRun(8, 'ok', 0.1, 0.1),
];
