import { assert, describe, it } from '@effect/vitest';
import { MiB } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { fakeModel } from '../testing/tuning.ts';
import { holdsKv, kvBytes, kvLayerBytes, recurrentBytes, SERVER_SLOTS, SERVER_UBATCH } from './memory.ts';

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

/** The loads of llama-server (build 58b4833a3) these sizes were read from: its `llama_kv_cache: size = …` lines. */
describe('kvBytes, against what llama-server allocates', () => {
  /** Muse-Glimmer 1.5 30B: 52 layers, a window of 2048 tokens on three layers out of four. */
  const muse: ModelInfo = {
    ...fakeModel({ layers: 52 }),
    headCountKv: Arr.makeBy(52, () => 2),
    slidingWindow: 2048,
    swaLayers: Arr.makeBy(52, (i) => i % 4 !== 3),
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
  };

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
