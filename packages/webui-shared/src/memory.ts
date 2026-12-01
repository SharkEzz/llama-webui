// The memory a model takes beyond its weights, shared by the server's estimator and the preset language: the KV
// cache of each layer and the compute buffers of a micro-batch.
import { dual } from 'effect/Function';
import type { CacheType } from './bench.ts';
import { MiB } from './format.ts';

/** Bytes per KV cache element. */
export const KV_BYTES: Readonly<Record<CacheType, number>> = {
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
};

/** The K and V cache types of a configuration. */
export interface KvTypes {
  readonly k: CacheType;
  readonly v: CacheType;
}

/** What the KV cache of a model depends on: its layers and the shape of their attention. */
export interface KvModel {
  readonly arch: string;
  readonly blockCount: number;
  readonly nextnLayers: number;
  readonly recurrent: boolean;
  readonly fullAttentionInterval: number | null;
  readonly slidingWindow: number | null;
  readonly swaPattern: number | null;
  readonly headCount: number;
  readonly headCountKv: ReadonlyArray<number>;
  readonly keyLength: number;
  readonly valueLength: number;
}

/** What the compute buffers of a model depend on. */
export interface ComputeModel {
  readonly embeddingLength: number;
  readonly vocabSize: number;
}

/** Architectures whose sliding-window pattern is not written in the GGUF. */
const SWA_PATTERN_DEFAULT: Readonly<Record<string, number>> = { 'gpt-oss': 2 };

const swaPattern = (m: KvModel): number => m.swaPattern ?? SWA_PATTERN_DEFAULT[m.arch] ?? 6;

/** The interval of full-attention layers, when the model has one (0 counts as none). */
const fullAttention = (m: KvModel): number | null =>
  m.fullAttentionInterval === null || m.fullAttentionInterval === 0 ? null : m.fullAttentionInterval;

/** Layer `i` has a KV cache: not an MTP layer, not a recurrent layer (copied from llama-tui). */
export const holdsKv: {
  (i: number): (m: KvModel) => boolean;
  (m: KvModel, i: number): boolean;
} = dual(2, (m: KvModel, i: number): boolean => {
  if (i >= m.blockCount - m.nextnLayers) return false;
  const interval = fullAttention(m);
  if (m.recurrent && interval === null) return false;
  if (interval !== null && i % interval !== interval - 1) return false;
  return true;
});

/** What one layer's KV cache is measured at: its index, the context, the cache types. */
export interface KvLayer {
  readonly layer: number;
  readonly ctx: number;
  readonly kv: KvTypes;
}

/** KV cache bytes of a layer at `ctx` tokens (K and V may differ in type); 0 without a cache. */
export const kvLayerBytes: {
  (layer: KvLayer): (m: KvModel) => number;
  (m: KvModel, layer: KvLayer): number;
} = dual(2, (m: KvModel, { layer: i, ctx, kv }: KvLayer): number => {
  if (!holdsKv(m, i)) return 0;
  const pattern = swaPattern(m);
  const heads = m.headCountKv[i] ?? m.headCountKv[0] ?? m.headCount;
  const tokens = m.slidingWindow !== null && i % pattern !== pattern - 1 ? Math.min(ctx, m.slidingWindow) : ctx;
  return heads * (m.keyLength * KV_BYTES[kv.k] + m.valueLength * KV_BYTES[kv.v]) * tokens;
});

/** What the whole KV cache is measured at: the context, the cache types. */
export interface KvAt {
  readonly ctx: number;
  readonly kv: KvTypes;
}

/** The KV cache of every layer at `ctx` tokens. */
export const kvBytes: {
  (at: KvAt): (m: KvModel) => number;
  (m: KvModel, at: KvAt): number;
} = dual(2, (m: KvModel, { ctx, kv }: KvAt): number => {
  let total = 0;
  for (let layer = 0; layer < m.blockCount; layer++) total += kvLayerBytes(m, { layer, ctx, kv });
  return total;
});

/** Compute buffers of the main GPU for a micro-batch of `ub` tokens. */
export const computeBytes: {
  (ub: number): (m: ComputeModel) => number;
  (m: ComputeModel, ub: number): number;
} = dual(2, (m: ComputeModel, ub: number): number => ub * (m.embeddingLength * 4 + m.vocabSize * 4) + 256 * MiB);
