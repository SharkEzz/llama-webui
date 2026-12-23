import { type BenchDevice, type CacheType, MiB } from '@llama-webui/shared';
import { Array as Arr, Number as Num, String as Str } from 'effect';
import { dual } from 'effect/Function';
import type { ModelInfo, TensorInfo } from '../models/gguf.ts';

/** Bytes per KV cache element. */
export const KV_BYTES = {
  f32: 4,
  f16: 2,
  bf16: 2,
  q8_0: 1.0625,
  f8_e4m3: 1,
  q5_1: 0.75,
  q5_0: 0.6875,
  q4_1: 0.625,
  q4_0: 0.5625,
  iq4_nl: 0.5625,
} as const satisfies Record<CacheType, number>;

/** The K and V cache types of a configuration. */
export interface KvTypes {
  readonly k: CacheType;
  readonly v: CacheType;
}

/**
 * llama-server's own defaults: without `-np` it opens 4 slots on one unified KV cache (`server.cpp`: "n_parallel is
 * set to auto, using n_parallel = 4 and kv_unified = true"), with a micro-batch of 512 tokens.
 */
export const SERVER_SLOTS = 4;
export const SERVER_UBATCH = 512;

/** llama.cpp pads a context and a sliding-window cache to this many cells (`GGML_PAD(…, 256)`). */
const CELL_PAD = 256;
const padCells = (cells: number): number => Math.ceil(cells / CELL_PAD) * CELL_PAD;

/** Layer `i` has a KV cache: not an MTP layer, not a recurrent one. */
export const holdsKv: {
  (i: number): (m: ModelInfo) => boolean;
  (m: ModelInfo, i: number): boolean;
} = dual(2, (m: ModelInfo, i: number): boolean => i < m.blockCount - m.nextnLayers && m.recurrentLayers[i] !== true);

/** What a KV cache is measured at: the context, the cache types, the slots that share it and the micro-batch. */
export interface KvSizing {
  readonly ctx: number;
  readonly kv: KvTypes;
  /** Parallel sequences of one unified cache (`-np`; llama-server's default: `SERVER_SLOTS`). */
  readonly slots: number;
  /** `-ub` (llama-server's default: `SERVER_UBATCH`). */
  readonly ub: number;
}

/** What one layer's KV cache is measured at: its index, and the sizing of the cache. */
export interface KvLayer extends KvSizing {
  readonly layer: number;
}

/**
 * KV cache bytes of a layer (K and V may differ in type); 0 without a cache. As llama.cpp allocates it, checked
 * against the loads of `memory.test.ts`: the context padded to 256 cells; on a sliding-window layer, the window of
 * every slot plus a micro-batch, padded too, within the context (`llama-kv-cache-iswa.cpp`); on a model with an
 * indexer, its key cache (K only, in the K type) over the whole context. Not modelled: slots that do not share a
 * cache (an explicit `-np` without `--kv-unified`), `--swa-full`.
 */
export const kvLayerBytes: {
  (layer: KvLayer): (m: ModelInfo) => number;
  (m: ModelInfo, layer: KvLayer): number;
} = dual(2, (m: ModelInfo, { layer: i, ctx, kv, slots, ub }: KvLayer): number => {
  if (!holdsKv(m, i)) return 0;
  const heads = m.headCountKv[i] ?? m.headCountKv[0] ?? m.headCount;
  const context = padCells(ctx);
  const cells =
    m.slidingWindow !== null && m.swaLayers[i] === true
      ? Math.min(context, padCells(m.slidingWindow * slots + ub))
      : context;
  return (
    heads * (m.keyLength * KV_BYTES[kv.k] + m.valueLength * KV_BYTES[kv.v]) * cells +
    m.indexerWidth * KV_BYTES[kv.k] * context
  );
});

/** KV cache bytes of the whole model: the sum of its layers' (`kvLayerBytes`). */
export const kvBytes: {
  (sizing: KvSizing): (m: ModelInfo) => number;
  (m: ModelInfo, sizing: KvSizing): number;
} = dual(2, (m: ModelInfo, sizing: KvSizing): number =>
  Num.sumAll(
    Arr.map(m.blockCount >= 1 ? Arr.makeBy(Math.floor(m.blockCount), (layer) => layer) : [], (layer) =>
      kvLayerBytes(m, { ...sizing, layer }),
    ),
  ),
);

/** Recurrent state of `slots` sequences (llama.cpp keeps one per slot), independent of the context. */
export const recurrentBytes: {
  (slots: number): (m: ModelInfo) => number;
  (m: ModelInfo, slots: number): number;
} = dual(2, (m: ModelInfo, slots: number): number => m.ssmStateBytesPerSeq * slots);

/** Compute buffers of the main GPU for a micro-batch of `ub` tokens. */
export const computeBytes: {
  (ub: number): (m: ModelInfo) => number;
  (m: ModelInfo, ub: number): number;
} = dual(2, (m: ModelInfo, ub: number): number => ub * (m.embeddingLength * 4 + m.vocabSize * 4) + 256 * MiB);

/** `--lazy-mode`: how llama.cpp reads the tensors an architecture marks for on-demand reading. */
export type LazyMode = 'on' | 'auto' | 'off';

/**
 * Above this size llama.cpp reads the per-layer embedding table from the mapped file on demand with `--lazy-mode auto`,
 * its default (`on`: at any size, `off`: never; `lazy_read::add` of `llama-model-loader.cpp`). A table read on demand
 * is in no VRAM, is not counted in the RAM a load needs (as llama.cpp's own fit does), and no `-ot` rule moves it. Not
 * modelled: `auto` falls back to `off` when the model is not memory-mapped and one of its devices cannot use a mapped
 * file (an integrated GPU).
 */
const LAZY_MIN_BYTES = 4 * 1024 ** 3;

/**
 * Only these architectures mark the table weight with TENSOR_READ_LAZY (qwen4exp, gemma4; the Engram table of
 * deepseek41 and hy-v4-flash).
 */
const LAZY_ARCHS = new Set(['qwen4exp', 'gemma4', 'deepseek41', 'hy_v4_flash']);

const readOnDemand = (arch: string, t: TensorInfo, mode: LazyMode): boolean =>
  t.name === 'per_layer_token_embd.weight' &&
  LAZY_ARCHS.has(arch) &&
  (mode === 'on' || (mode === 'auto' && t.bytes > LAZY_MIN_BYTES));

/** The tensors of `m` that llama.cpp leaves in the file under `mode` and reads on demand, instead of loading them. */
export const onDemandTensors: {
  (mode: LazyMode): (m: ModelInfo) => Array<TensorInfo>;
  (m: ModelInfo, mode: LazyMode): Array<TensorInfo>;
} = dual(2, (m: ModelInfo, mode: LazyMode): Array<TensorInfo> =>
  Arr.filter(m.tensors, (t) => readOnDemand(m.arch, t, mode)),
);

/** The bytes of `onDemandTensors`: in no VRAM and in no RAM a load needs. */
export const onDemandBytes: {
  (mode: LazyMode): (m: ModelInfo) => number;
  (m: ModelInfo, mode: LazyMode): number;
} = dual(2, (m: ModelInfo, mode: LazyMode): number => Num.sumAll(Arr.map(onDemandTensors(m, mode), (t) => t.bytes)));

/**
 * An input tensor, which llama.cpp keeps on the host whatever `-ngl` says: the embedding of the tokens, and the
 * per-layer embedding table (in the model's file, in a shard of its own or in another file given by `--ple`; read on
 * demand above a size: `onDemandTensors`). Checked on loads with every layer on a GPU: the host buffer of the model
 * is `token_embd.weight`, to the byte.
 */
export const isInputTensor = (name: string): boolean =>
  Str.startsWith('token_embd.')(name) || Str.startsWith('per_layer_token_embd.')(name);

/** The bytes of the input tensors of `m` a load under `mode` holds in RAM, whatever the offload: in no VRAM. */
export const hostBytes: {
  (mode: LazyMode): (m: ModelInfo) => number;
  (m: ModelInfo, mode: LazyMode): number;
} = dual(2, (m: ModelInfo, mode: LazyMode): number => {
  const onDemand = new Set(onDemandTensors(m, mode));
  return Num.sumAll(
    Arr.map(
      Arr.filter(m.tensors, (t) => isInputTensor(t.name) && !onDemand.has(t)),
      (t) => t.bytes,
    ),
  );
});

/** VRAM kept free on a card: CUDA/Vulkan context, fragmentation. */
export const marginBytes = (totalBytes: number): number => 512 * MiB + 0.04 * totalBytes;

/** What the estimator may fill on a device: total, minus the margin, minus the VRAM other processes hold (#26). */
export const budgetBytes = (d: BenchDevice): number => {
  const total = d.totalMib * MiB;
  return Math.max(0, total - marginBytes(total) - (d.otherUsedMib ?? 0) * MiB);
};
