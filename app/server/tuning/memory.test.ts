import { assert, describe, it } from '@effect/vitest';
import { MiB } from '@llama-webui/shared';
import { Array as Arr, Number as Num } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { fakeModel } from '../testing/tuning.ts';
import {
  type CardLoad,
  type ComputeSizing,
  cardComputeBytes,
  holdsKv,
  hostComputeBytes,
  kvBytes,
  kvLayerBytes,
  PIPELINE_COPIES,
  recurrentBytes,
  SERVER_SLOTS,
  SERVER_UBATCH,
} from './memory.ts';

const f16 = { k: 'f16', v: 'f16' } as const;
/** llama-server's defaults. */
const SERVER = { kv: f16, slots: SERVER_SLOTS, ub: SERVER_UBATCH };

describe('kvLayerBytes', () => {
  it('an f8_e4m3 KV cache takes half the bytes of an f16 one', () => {
    const dense = fakeModel({ layers: 36 });
    const full = kvLayerBytes(dense, { layer: 0, ctx: 65536, ...SERVER });
    assert.isAbove(full, 0);
    assert.strictEqual(
      kvLayerBytes(dense, { layer: 0, ctx: 65536, ...SERVER, kv: { k: 'f8_e4m3', v: 'f8_e4m3' } }) * 2,
      full,
    );
  });

  it('K and V are measured with their own types', () => {
    const dense = fakeModel({ layers: 4 });
    const mixed = kvLayerBytes(dense, { layer: 0, ctx: 4096, ...SERVER, kv: { k: 'q8_0', v: 'f16' } });
    const both = kvLayerBytes(dense, { layer: 0, ctx: 4096, ...SERVER, kv: { k: 'q8_0', v: 'q8_0' } });
    assert.isAbove(mixed, both);
    assert.isBelow(mixed, kvLayerBytes(dense, { layer: 0, ctx: 4096, ...SERVER }));
  });

  it('the MTP layers hold no KV cache', () => {
    const m = { ...fakeModel({ layers: 4 }), nextnLayers: 1 };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3], (i) => holdsKv(m, i)),
      [true, true, true, false],
    );
    assert.strictEqual(kvLayerBytes(m, { layer: 3, ctx: 4096, ...SERVER }), 0);
  });

  it('a sliding-window layer has its own key and value lengths when the header gives them', () => {
    // Gemma 4: 256 per head in the window, 512 over the whole context.
    const lengths = { keyLength: 512, valueLength: 512, keyLengthSwa: 256, valueLengthSwa: 256 };
    const m = { ...fakeModel({ layers: 2 }), ...lengths, slidingWindow: 1024, swaLayers: [true, false] };
    // 4 slots of the window and a micro-batch: 4608 cells, 4 KV heads, K and V in f16.
    assert.strictEqual(kvLayerBytes(m, { layer: 0, ctx: 32_768, ...SERVER }), 4 * (256 + 256) * 2 * 4608);
    assert.strictEqual(kvLayerBytes(m, { layer: 1, ctx: 32_768, ...SERVER }), 4 * (512 + 512) * 2 * 32_768);
  });

  it('DeepSeek-V4 caches keys alone, for each slot: its window, then the compressed ones (#264)', () => {
    const m = {
      ...fakeModel({ layers: 2 }),
      headCountKv: [1, 1],
      keyLength: 512,
      slidingWindow: 1024,
      swaLayers: [true, true],
      blockKeys: [null, { ratio: 4, width: 640, state: 20_480 }],
    };
    // The window and a micro-batch: 1536 cells, in f16, for each of the 4 slots.
    const window = 4 * 512 * 2 * 1536;
    assert.strictEqual(kvLayerBytes(m, { layer: 0, ctx: 32_768, ...SERVER }), window);
    assert.strictEqual(
      kvLayerBytes(m, { layer: 1, ctx: 32_768, ...SERVER }),
      window + 4 * (640 * 2 * 8192 + 20_480 * 4),
    );
  });

  it('a layer that reads the cache of another one holds none', () => {
    const m = { ...fakeModel({ layers: 4 }), sharedKvLayers: [false, false, true, true] };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3], (i) => holdsKv(m, i)),
      [true, true, false, false],
    );
    assert.strictEqual(kvLayerBytes(m, { layer: 3, ctx: 4096, ...SERVER }), 0);
  });

  it('a recurrent layer holds no KV cache', () => {
    const hybrid = { ...fakeModel({ layers: 8 }), recurrent: true, recurrentLayers: Arr.makeBy(8, (i) => i % 4 !== 3) };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3, 4, 5, 6, 7], (i) => holdsKv(hybrid, i)),
      [false, false, false, true, false, false, false, true],
    );
    const pure = { ...fakeModel({ layers: 4 }), recurrent: true, recurrentLayers: [true, true, true, true] };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3], (i) => holdsKv(pure, i)),
      [false, false, false, false],
    );
  });

  it('a sliding-window layer caches the window, the full-attention one the whole context', () => {
    const m = { ...fakeModel({ layers: 6 }), slidingWindow: 1024, swaLayers: Arr.makeBy(6, (i) => i % 3 !== 2) };
    const one = { kv: f16, slots: 1, ub: 0 };
    const window = kvLayerBytes(m, { layer: 0, ctx: 32768, ...one });
    const full = kvLayerBytes(m, { layer: 2, ctx: 32768, ...one });
    assert.strictEqual(full, window * 32);
    // Below the window, both cache the context.
    assert.strictEqual(
      kvLayerBytes(m, { layer: 0, ctx: 512, ...one }),
      kvLayerBytes(m, { layer: 2, ctx: 512, ...one }),
    );
  });

  it('a pattern of one flag per layer says which layers slide, one it does not name caches the whole context', () => {
    const m = { ...fakeModel({ layers: 4 }), slidingWindow: 1024, swaLayers: [false, true, true] };
    const at = (layer: number) => kvLayerBytes(m, { layer, ctx: 32768, kv: f16, slots: 1, ub: 0 });
    assert.deepStrictEqual(Arr.map([0, 1, 2, 3], at), [at(1) * 32, at(1), at(1), at(1) * 32]);
  });

  it('a context is padded to 256 cells, as llama.cpp pads it', () => {
    const dense = fakeModel({ layers: 4 });
    const at = (ctx: number) => kvLayerBytes(dense, { layer: 0, ctx, ...SERVER });
    assert.strictEqual(at(4000), at(4096));
    assert.isAbove(at(4097), at(4096));
  });
});

/** Muse-Glimmer 1.5 30B: 52 layers, a window of 2048 tokens on three layers out of four. */
const muse: ModelInfo = {
  ...fakeModel({ layers: 52 }),
  headCountKv: Arr.makeBy(52, () => 2),
  slidingWindow: 2048,
  swaLayers: Arr.makeBy(52, (i) => i % 4 !== 3),
  embeddingLength: 6656,
  vocabSize: 202048,
  feedForwardFloats: 3 * 19968,
};
/** Qwen4 35B: 40 layers and an MTP one, attention every fourth layer, an indexer of pooled keys. */
const qwen4: ModelInfo = {
  ...fakeModel({ layers: 41 }),
  headCountKv: Arr.makeBy(41, () => 2),
  keyLength: 256,
  valueLength: 256,
  nextnLayers: 1,
  recurrent: true,
  recurrentLayers: Arr.makeBy(41, (i) => i < 40 && i % 4 !== 3),
  indexerWidth: 256,
  ssmStateBytesPerSeq: 30 * 548864 * 4,
  headCount: 16,
  embeddingLength: 2048,
  vocabSize: 248320,
  indexerPool: 4,
  feedForwardFloats: 8 * (512 + 512 + 2048),
  streams: 4,
};
/** NemoChonk Nano 95B: 8 attention layers out of 40, told by their KV heads, an indexer of raw keys. */
const attention = new Set([3, 7, 12, 17, 22, 27, 32, 36]);
const nemochonk: ModelInfo = {
  ...fakeModel({ layers: 40 }),
  headCountKv: Arr.makeBy(40, (i) => (attention.has(i) ? 1 : 0)),
  keyLength: 256,
  valueLength: 256,
  recurrent: true,
  recurrentLayers: Arr.makeBy(40, (i) => !attention.has(i)),
  indexerWidth: 128,
  headCount: 16,
  embeddingLength: 3072,
  vocabSize: 262144,
  indexerPool: 1,
  feedForwardFloats: 10 * (4096 + 768),
  streams: 3,
};

/** The loads of llama-server (build 58b4833a3) these sizes were read from: its `llama_kv_cache: size = …` lines. */
describe('kvBytes, against what llama-server allocates', () => {
  it('a sliding-window model: the window of every slot and a micro-batch, padded to 256 cells', () => {
    // 4096 cells: 52 MiB on the 13 full layers, 156 MiB on the 39 window layers.
    assert.strictEqual(kvBytes(muse, { ctx: 4096, ...SERVER }), 208 * MiB);
    // 32768 cells: 416 MiB, and 8704 cells (2048 x 4 + 512): 331.5 MiB.
    assert.strictEqual(kvBytes(muse, { ctx: 32768, ...SERVER }), 747.5 * MiB);
  });

  it('one slot (-np 1) keeps one window: 2560 cells', () => {
    assert.strictEqual(kvBytes(muse, { ctx: 32768, ...SERVER, slots: 1 }), (416 + 97.5) * MiB);
  });

  it('a micro-batch of 2048 widens the window cache: 10240 cells', () => {
    assert.strictEqual(kvBytes(muse, { ctx: 32768, ...SERVER, ub: 2048 }), (416 + 390) * MiB);
  });

  it('a q8_0 cache: 221 MiB and 176.11 MiB', () => {
    const q8 = { k: 'q8_0', v: 'q8_0' } as const;
    assert.strictEqual(kvBytes(muse, { ctx: 32768, ...SERVER, kv: q8 }), (221 + 176.109375) * MiB);
  });

  it("a hybrid model with an indexer: the attention layers' cache and the indexer's keys", () => {
    // 80 MiB and 20 MiB of indexer keys, then 640 MiB and 160 MiB.
    assert.strictEqual(kvBytes(qwen4, { ctx: 4096, ...SERVER }), 100 * MiB);
    assert.strictEqual(kvBytes(qwen4, { ctx: 32768, ...SERVER }), 800 * MiB);
    // The indexer has no V cache and takes the K type.
    const q8 = { k: 'q8_0', v: 'f16' } as const;
    assert.strictEqual(kvBytes(qwen4, { ctx: 4096, ...SERVER, kv: q8 }), (40 * 0.53125 + 40 + 20 * 0.53125) * MiB);
  });

  it('attention layers told by their KV heads: 32 MiB and 8 MiB of indexer keys, then 256 MiB and 64 MiB', () => {
    assert.strictEqual(kvBytes(nemochonk, { ctx: 4096, ...SERVER }), 40 * MiB);
    assert.strictEqual(kvBytes(nemochonk, { ctx: 32768, ...SERVER }), 320 * MiB);
  });

  it('the recurrent state is kept per slot: 251.25 MiB of R and S for the 4 slots of Qwen4', () => {
    assert.strictEqual(recurrentBytes(qwen4, 4), 251.25 * MiB);
    assert.strictEqual(recurrentBytes(qwen4, 1), 62.8125 * MiB);
    assert.strictEqual(recurrentBytes(muse, 4), 0);
  });
});

/**
 * The `compute buffer size` lines of llama-server (build 20dfac565, 4 slots), in MiB, against the estimate: never under
 * by more than the margin of a card absorbs, and close enough above not to refuse what fits.
 */
describe('cardComputeBytes and hostComputeBytes, against what llama-server allocates', () => {
  const q8 = { k: 'q8_0', v: 'q8_0' } as const;
  const sizing = (o: Partial<ComputeSizing>): ComputeSizing => ({
    ctx: 32768,
    kv: f16,
    slots: SERVER_SLOTS,
    ub: SERVER_UBATCH,
    flash: true,
    fused: true,
    outputs: SERVER_SLOTS,
    copies: 1,
    ...o,
  });
  const FIRST: CardLoad = { first: true, output: false, copiedBytes: 0, cpuLayers: false };
  const LAST: CardLoad = { ...FIRST, first: false, output: true };
  const card = (m: ModelInfo, o: Partial<ComputeSizing>, load: CardLoad = FIRST): number =>
    cardComputeBytes(m, { ...sizing(o), ...load }) / MiB;
  const host = (m: ModelInfo, o: Partial<ComputeSizing>, gpu = true): number =>
    hostComputeBytes(m, { ...sizing(o), gpu }) / MiB;
  /** Empty when `estimated` is that close to `measured`, else both figures. */
  const miss = (estimated: number, measured: number, { under, over }: { under: number; over: number }): string =>
    Num.between(estimated, { minimum: measured - under, maximum: measured + over })
      ? ''
      : `${estimated} MiB estimated, ${measured} MiB measured`;
  const piped = { copies: PIPELINE_COPIES };

  it('one card: grows with the micro-batch, and with the context by the attention mask', () => {
    const exact = { under: 1, over: 1 };
    assert.isEmpty(miss(card(muse, { ctx: 4096, ub: 256 }), 82.19, exact));
    assert.isEmpty(miss(card(muse, { ctx: 4096 }), 164.2, exact));
    assert.isEmpty(miss(card(muse, { ctx: 4096, ub: 1024 }), 328.22, exact));
    assert.isEmpty(miss(card(muse, { ctx: 4096, ub: 2048 }), 656.25, exact));
    assert.isEmpty(miss(card(muse, { ctx: 4096, slots: 1, outputs: 1 }), 162.57, exact));
    assert.isEmpty(miss(card(muse, { ctx: 32768 }), 197.21, exact));
  });

  it('several cards in a pipeline: each holds 4 copies of the inputs', () => {
    const near = { under: 1, over: 14 };
    for (const [ctx, first, last] of [
      [4096, 240.63, 227.69],
      [32768, 372.66, 359.72],
      [131072, 762.66, 749.72],
      [524288, 2322.66, 2309.72],
    ] as const) {
      assert.isEmpty(miss(card(muse, { ctx, ...piped }), first, near));
      assert.isEmpty(miss(card(muse, { ctx, ...piped }, LAST), last, near));
    }
    assert.isEmpty(miss(card(muse, { ctx: 131072, kv: q8, ub: 2048, ...piped }), 3048.96, near));
  });

  it('a cache that is not f16 is converted to f16, a layer at a time', () => {
    const near = { under: 1, over: 16 };
    assert.isEmpty(miss(card(muse, { ctx: 262144, kv: q8 }), 579.65, near));
    assert.isEmpty(miss(card(muse, { ctx: 1048576, kv: q8 }), 2127.65, near));
    assert.isEmpty(miss(card(muse, { ctx: 524288, kv: q8, ...piped }), 2728.72, near));
    assert.isEmpty(miss(card(muse, { ctx: 262144, kv: { k: 'f8_e4m3', v: 'f8_e4m3' }, ...piped }), 1424.72, near));
  });

  it('without flash attention, the scores of every head are held in f32', () => {
    assert.isEmpty(miss(card(muse, { ctx: 4096, flash: false }), 313.07, { under: 1, over: 16 }));
    assert.isEmpty(miss(card(muse, { ctx: 32768, flash: false, ...piped }), 2466.15, { under: 1, over: 16 }));
    assert.isEmpty(miss(card(qwen4, { flash: false, ...piped }), 1233.26, { under: 1, over: 16 }));
  });

  it('a card that computes layers left in RAM holds a copy of their largest tensor', () => {
    // -ngl 12: the 71.3 MiB feed-forward tensors, and the KV cache of a layer.
    const partial = { ...FIRST, copiedBytes: 71.3 * MiB, cpuLayers: true };
    assert.isEmpty(miss(card(muse, {}, partial), 270.42, { under: 1, over: 30 }));
    assert.isEmpty(miss(card(muse, { ctx: 1048576 }, partial), 2121.13, { under: 1, over: 110 }));
    assert.isEmpty(miss(card(muse, { ctx: 262144, ub: 2048 }, partial), 1866.63, { under: 1, over: 110 }));
    // -ncmoe 40: the 816 MiB expert tensors of NemoChonk.
    assert.isEmpty(
      miss(card(nemochonk, { ctx: 4096 }, { ...FIRST, copiedBytes: 816 * MiB }), 1016, { under: 1, over: 30 }),
    );
  });

  it('a sparse-attention model: the scores of its indexer, over the pooled keys when it pools them', () => {
    const near = { under: 40, over: 160 };
    assert.isEmpty(miss(card(nemochonk, { kv: q8 }, LAST), 255, near));
    assert.isEmpty(miss(card(nemochonk, { ctx: 262144, kv: q8 }, LAST), 846.51, near));
    assert.isEmpty(miss(card(nemochonk, { ctx: 131072, kv: q8, ub: 2048 }, LAST), 1818.03, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 4096 }), 118.44, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 262144, kv: q8 }), 675.13, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 131072, kv: q8, ...piped }), 588.83, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 131072, kv: q8, ub: 2048, ...piped }, LAST), 1622.57, near));
  });

  it('one card that is not CUDA turns the fused selection of a pooled indexer off, on every card', () => {
    const near = { under: 110, over: 40 };
    const mixed = { fused: false };
    assert.isEmpty(miss(card(qwen4, { ctx: 32768, kv: q8, ...mixed }), 185.16, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 262144, ...mixed }), 538.5, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 262144, kv: q8, ...mixed }), 1066.5, near));
    assert.isEmpty(miss(card(qwen4, { ctx: 1048576, kv: q8, ...mixed }), 4057.26, near));
    // NemoChonk does not pool its keys: the same buffer with a ROCm card.
    assert.isEmpty(miss(card(nemochonk, { ctx: 1048576, kv: q8, ...mixed }, LAST), 3188, near));
  });

  it('llama-bench keeps the logits of the whole micro-batch, on the card of the output', () => {
    const bench = { ctx: 512, slots: 1, outputs: 512 };
    assert.isEmpty(miss(card(muse, bench, { ...FIRST, output: true }), 407.74, { under: 1, over: 16 }));
    assert.isEmpty(miss(card(muse, { ...bench, ...piped }, LAST), 476.76, { under: 1, over: 16 }));
    assert.isEmpty(miss(card(qwen4, { ...bench, ...piped }, LAST), 585.89, { under: 8, over: 16 }));
  });

  it('the host holds the inputs too, and the whole graph without a card', () => {
    assert.isEmpty(miss(host(muse, {}), 106.16, { under: 1, over: 14 }));
    assert.isEmpty(miss(host(muse, { ctx: 1048576 }), 1113.66, { under: 1, over: 14 }));
    assert.isEmpty(miss(host(muse, { ...piped }), 307.63, { under: 1, over: 14 }));
    assert.isEmpty(miss(host(qwen4, { ctx: 131072, kv: q8, ...piped }), 184.01, { under: 1, over: 14 }));
    assert.isEmpty(miss(host(muse, { ctx: 4096 }, false), 190.15, { under: 1, over: 1 }));
    // The CPU reads a quantized cache as it is.
    assert.isEmpty(miss(host(muse, { ctx: 1048576, kv: q8 }, false), 1230.66, { under: 1, over: 1 }));
    assert.isEmpty(miss(host(nemochonk, {}, false), 218.52, { under: 1, over: 60 }));
  });
});
