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

/** Layer `i` has a KV cache of its own: not an MTP layer, not a recurrent one, not one that reads another layer's. */
export const holdsKv: {
  (i: number): (m: ModelInfo) => boolean;
  (m: ModelInfo, i: number): boolean;
} = dual(
  2,
  (m: ModelInfo, i: number): boolean =>
    i < m.blockCount - m.nextnLayers && m.recurrentLayers[i] !== true && m.sharedKvLayers[i] !== true,
);

/** What a KV cache is measured at: the context, the cache types, the slots that share it and the micro-batch. */
export interface KvSizing {
  readonly ctx: number;
  readonly kv: KvTypes;
  /** Parallel sequences of one unified cache (`-np`; llama-server's default: `SERVER_SLOTS`). */
  readonly slots: number;
  /** `-ub` (llama-server's default: `SERVER_UBATCH`). */
  readonly ub: number;
  /** `--swa-full`: the sliding-window layers cache the whole context too. */
  readonly swaFull?: boolean;
}

/** What one layer's KV cache is measured at: its index, and the sizing of the cache. */
export interface KvLayer extends KvSizing {
  readonly layer: number;
}

/**
 * What a layer of DeepSeek-V4 caches (`llama-kv-cache-dsv4.cpp`): keys and no values, for each slot apart even on a
 * unified cache: those of its window and a micro-batch, then the compressed ones over the whole context, and the state
 * of the compressor.
 */
const blockKeysBytes = (m: ModelInfo, { layer, ctx, kv, slots, ub }: KvLayer): number => {
  const context = padCells(ctx);
  const window = Math.min(context, padCells((m.slidingWindow ?? 0) + ub));
  const raw = (m.headCountKv[layer] ?? m.headCount) * m.keyLength * window;
  const keys = m.blockKeys?.[layer] ?? null;
  const compressed = keys === null ? 0 : keys.width * padCells(context / keys.ratio);
  return slots * ((raw + compressed) * KV_BYTES[kv.k] + (keys?.state ?? 0) * KV_BYTES.f32);
};

/**
 * KV cache bytes of a layer (K and V may differ in type); 0 without a cache. As llama.cpp allocates it, checked
 * against the loads of `memory.test.ts`: the context padded to 256 cells; on a sliding-window layer, the window of
 * every slot plus a micro-batch, padded too, within the context (`llama-kv-cache-iswa.cpp`); on a model with an
 * indexer, its key cache (K only, in the K type) over the whole context. DeepSeek-V4 is the exception (`blockKeysBytes`),
 * sized from the source and not checked against a load. Not modelled: slots that do not share a
 * cache (an explicit `-np` without `--kv-unified`).
 */
export const kvLayerBytes: {
  (layer: KvLayer): (m: ModelInfo) => number;
  (m: ModelInfo, layer: KvLayer): number;
} = dual(2, (m: ModelInfo, { layer: i, ctx, kv, slots, ub, swaFull }: KvLayer): number => {
  if (!holdsKv(m, i)) return 0;
  if (m.blockKeys !== null) return blockKeysBytes(m, { layer: i, ctx, kv, slots, ub });
  const heads = m.headCountKv[i] ?? m.headCountKv[0] ?? m.headCount;
  const context = padCells(ctx);
  const swa = m.swaLayers[i] === true;
  const cells =
    m.slidingWindow !== null && swa && swaFull !== true
      ? Math.min(context, padCells(m.slidingWindow * slots + ub))
      : context;
  const k = swa ? m.keyLengthSwa : m.keyLength;
  const v = swa ? m.valueLengthSwa : m.valueLength;
  return heads * (k * KV_BYTES[kv.k] + v * KV_BYTES[kv.v]) * cells + m.indexerWidth * KV_BYTES[kv.k] * context;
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

/** Copies of its inputs a scheduler keeps on every device with pipeline parallelism (`GGML_SCHED_MAX_COPIES`). */
export const PIPELINE_COPIES = 4;

/** What the compute buffers are measured at: the KV cache, and what the graph of a micro-batch adds. */
export interface ComputeSizing extends KvSizing {
  /** Flash attention (`-fa on` or `auto`): without it the scores of every head are held. */
  readonly flash: boolean;
  /**
   * Every card runs llama.cpp's fused top-k selection (CUDA does, ROCm does not; Vulkan was not measured): one that
   * does not turns it off for the whole graph, and each card then masks every cell under a pooled indexer.
   */
  readonly fused: boolean;
  /** Tokens of a micro-batch whose logits are kept: one per slot for llama-server, all of them for llama-bench. */
  readonly outputs: number;
  /** `PIPELINE_COPIES` with pipeline parallelism, else 1. */
  readonly copies: number;
}

/** What a card computes, on top of its own layers. */
export interface CardLoad {
  /** It is the first of `-dev`: the token embeddings come in there, and it computes for the layers left in RAM. */
  readonly first: boolean;
  /** It computes the logits. */
  readonly output: boolean;
  /** The largest layer tensor left in RAM that it copies to compute with, one at a time; 0 without one. */
  readonly copiedBytes: number;
  /** Whole layers are left in RAM (`-ngl`): their KV cache is copied too. */
  readonly cpuLayers: boolean;
}

/** The parts of a graph's memory that the card and host sizes share, in bytes. */
interface GraphParts {
  /** Cells of the widest KV cache, 0 without an attention layer. */
  readonly cells: number;
  /** The inputs of the attention layers: masks (cells x micro-batch) and lists of cells. */
  readonly masks: number;
  /** One embedding per token. */
  readonly embeddings: number;
  /** The scratch of a layer besides its feed-forward or its attention. */
  readonly layer: number;
  /** The scores an indexer gives the keys it searches. */
  readonly scores: number;
}

const F32 = 4;
const I32 = 4;

const graphParts = (m: ModelInfo, { ctx, slots, ub, flash }: ComputeSizing): GraphParts => {
  const context = padCells(ctx);
  let full = false;
  let windowed = false;
  for (let i = 0; i < m.blockCount; i++) {
    if (!holdsKv(m, i) || m.headCountKv[i] === 0) continue;
    // The compressed keys of DeepSeek-V4 span the context: counted as a full cache, which is above what they need.
    if (m.slidingWindow !== null && m.swaLayers[i] === true && m.blockKeys === null) windowed = true;
    else full = true;
  }
  const window = windowed ? Math.min(context, padCells((m.slidingWindow ?? 0) * slots + ub)) : 0;
  const maskOf = (cells: number, keys: number): number =>
    keys * ub * (flash ? 2 : F32) + (flash ? cells * slots * I32 : 0);
  // An indexer that pools its keys masks the pools, and lists the cells of each.
  const keys = m.indexerPool > 1 ? Math.ceil(context / m.indexerPool) : context;
  const pools = m.indexerPool > 1 ? (context + keys) * I32 : 0;
  const embeddings = ub * m.embeddingLength * F32;
  return {
    cells: full ? context : window,
    masks: (full ? maskOf(context, keys) + pools : 0) + (windowed ? maskOf(window, window) : 0),
    embeddings,
    layer: embeddings * (m.streams > 1 ? 6 * m.streams : 3),
    scores: full && m.indexerPool > 0 ? keys * ub * F32 : 0,
  };
};

/** The scratch of the attention of a layer: the converted cache (a card), the scores of an indexer, those of the heads. */
const attentionBytes = (
  m: ModelInfo,
  s: ComputeSizing,
  { cells, layer, scores }: GraphParts,
  card: boolean,
): number => {
  // With hyper-connections, the scratch of the layer was measured with its queries.
  const queries = m.streams > 1 ? 0 : 2 * m.headCount * m.keyLength * s.ub * F32;
  if (!s.flash) return layer + queries + cells * s.ub * m.headCount * F32 + 2 * scores;
  const toF16 = (type: CacheType, width: number): number => (type === 'f16' ? 0 : width * 2);
  const heads = Arr.reduce(m.headCountKv, 0, Num.max);
  const converted = card ? heads * (toF16(s.kv.k, m.keyLength) + toF16(s.kv.v, m.valueLength)) * cells : 0;
  const unfused = m.indexerPool > 1 && !s.fused ? cells * s.ub * 2 : 0;
  return layer + queries + unfused + (m.indexerPool > 1 ? converted + scores : Math.max(converted, scores));
};

/**
 * Compute buffer of a card that holds layers, or that computes for those in RAM. The buffer is the peak of the graph
 * of one micro-batch (`sched_reserve` of `llama-context.cpp`, `ggml-alloc.c`), not a sum of its tensors:
 *
 * - its inputs, held all along: the attention mask, cells x micro-batch, and with pipeline parallelism the
 *   embeddings, all of them `PIPELINE_COPIES` times;
 * - the largest of three moments: the feed-forward of a layer; its attention, which converts a cache that is not f16
 *   to f16 (`ggml_cuda_flash_attn_ext_get_alloc_size`), or without flash attention holds cells x micro-batch x heads
 *   scores; the logits;
 * - what it copies from RAM to compute the layers left there (`op_offload`).
 *
 * Checked against the loads of `memory.test.ts`, on CUDA and ROCm (Vulkan is assumed to be alike). Not modelled: the
 * graph of a projector or of a draft model, and an indexer other than those of `INDEXER_ROWS`.
 */
export const cardComputeBytes: {
  (sizing: ComputeSizing & CardLoad): (m: ModelInfo) => number;
  (m: ModelInfo, sizing: ComputeSizing & CardLoad): number;
} = dual(2, (m: ModelInfo, s: ComputeSizing & CardLoad): number => {
  const parts = graphParts(m, s);
  const { cells, masks, embeddings, layer } = parts;
  const heads = Arr.reduce(m.headCountKv, 0, Num.max);
  const copiedKv = s.cpuLayers
    ? heads * (m.keyLength * KV_BYTES[s.kv.k] + m.valueLength * KV_BYTES[s.kv.v]) * cells
    : 0;
  const entering = s.copies > 1 ? embeddings * (s.first ? 1 : m.streams) : 0;
  const peak = Math.max(
    layer + s.ub * m.feedForwardFloats * F32,
    attentionBytes(m, s, parts, true) + copiedKv,
    s.output ? s.outputs * m.vocabSize * F32 + 2 * m.streams * embeddings : 0,
  );
  const copied = s.copiedBytes + (s.cpuLayers ? 2 * m.streams * embeddings : 0);
  return s.copies * (masks + entering) + peak + copied;
});

/** Whether a card computes (`gpu`), or the CPU alone. */
export interface HostLoad {
  readonly gpu: boolean;
}

/** Compute buffer in RAM: with a card, the inputs it is fed from; without one, the whole graph. */
export const hostComputeBytes: {
  (sizing: ComputeSizing & HostLoad): (m: ModelInfo) => number;
  (m: ModelInfo, sizing: ComputeSizing & HostLoad): number;
} = dual(2, (m: ModelInfo, s: ComputeSizing & HostLoad): number => {
  const parts = graphParts(m, s);
  const { masks, embeddings, layer } = parts;
  if (s.gpu) return s.copies * masks + (s.copies > 1 ? 12 : 6) * embeddings;
  return (
    masks +
    2 * m.streams * embeddings +
    Math.max(
      layer + s.ub * m.feedForwardFloats * F32,
      attentionBytes(m, s, parts, false),
      s.outputs * m.vocabSize * F32 + layer,
    )
  );
});

/** `--lazy-mode`: how llama.cpp reads the tensors an architecture marks for on-demand reading. */
export type LazyMode = 'on' | 'auto' | 'off';

/**
 * Above this size llama.cpp reads the per-layer embedding table from the mapped file on demand with `--lazy-mode auto`,
 * its default (`on`: at any size, `off`: never; `lazy_read::add` of `llama-model-loader.cpp`). A table read on demand
 * is in no VRAM, is not counted in the RAM a load needs (as llama.cpp's own fit does), and no `-ot` rule moves it. Not
 * modelled: `auto` falls back to `off` when the model is not memory-mapped and one of its devices cannot use a mapped
 * file (an integrated GPU).
 */
export const LAZY_MIN_BYTES = 4 * 1024 ** 3;

/**
 * Only these architectures mark the table weight with TENSOR_READ_LAZY (qwen4exp and clef2 built on it, gemma4;
 * the Engram table of deepseek41 and hy-v4-flash).
 */
export const LAZY_ARCHS = new Set(['qwen4exp', 'clef2', 'gemma4', 'deepseek41', 'hy_v4_flash']);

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
