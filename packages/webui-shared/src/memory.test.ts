import { Array as Arr } from 'effect';
import { assert, describe, it } from 'vitest';
import { computeBytes, holdsKv, type KvModel, kvBytes, kvLayerBytes } from './memory.ts';

const f16 = { k: 'f16', v: 'f16' } as const;

/** A dense model of `layers` layers with the attention of a Qwen3: 32 heads, 4 of them for the KV, 128 wide. */
const dense = (layers: number): KvModel => ({
  arch: 'qwen3',
  blockCount: layers,
  nextnLayers: 0,
  recurrent: false,
  fullAttentionInterval: null,
  slidingWindow: null,
  swaPattern: null,
  headCount: 32,
  headCountKv: Arr.makeBy(layers, () => 4),
  keyLength: 128,
  valueLength: 128,
});

/** The attention shape of the model of the preset language's test context. */
const MODEL: KvModel = { ...dense(48), arch: 'qwen3moe', headCountKv: [4] };

describe('kvLayerBytes', () => {
  it('an f8_e4m3 KV cache takes half the bytes of an f16 one', () => {
    const m = dense(36);
    const full = kvLayerBytes(m, { layer: 0, ctx: 65536, kv: f16 });
    assert.isAbove(full, 0);
    assert.strictEqual(kvLayerBytes(m, { layer: 0, ctx: 65536, kv: { k: 'f8_e4m3', v: 'f8_e4m3' } }) * 2, full);
  });

  it('K and V are measured with their own types', () => {
    const m = dense(4);
    const mixed = kvLayerBytes(m, { layer: 0, ctx: 4096, kv: { k: 'q8_0', v: 'f16' } });
    const both = kvLayerBytes(m, { layer: 0, ctx: 4096, kv: { k: 'q8_0', v: 'q8_0' } });
    assert.isAbove(mixed, both);
    assert.isBelow(mixed, kvLayerBytes(m, { layer: 0, ctx: 4096, kv: f16 }));
  });

  it('the MTP layers hold no KV cache', () => {
    const m = { ...dense(4), nextnLayers: 1 };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3], (i) => holdsKv(m, i)),
      [true, true, true, false],
    );
    assert.strictEqual(kvLayerBytes(m, { layer: 3, ctx: 4096, kv: f16 }), 0);
  });

  it('a recurrent model keeps a cache only on its full-attention layers', () => {
    const hybrid = { ...dense(8), recurrent: true, fullAttentionInterval: 4 };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3, 4, 5, 6, 7], (i) => holdsKv(hybrid, i)),
      [false, false, false, true, false, false, false, true],
    );
    // Without an interval (0 counts as none), a recurrent model has no KV cache at all.
    const pure = { ...dense(4), recurrent: true, fullAttentionInterval: 0 };
    assert.deepStrictEqual(
      Arr.map([0, 1, 2, 3], (i) => holdsKv(pure, i)),
      [false, false, false, false],
    );
  });

  it('a sliding-window layer caches the window, the full-attention one the whole context', () => {
    const m = { ...dense(6), slidingWindow: 1024, swaPattern: 3 };
    const window = kvLayerBytes(m, { layer: 0, ctx: 32768, kv: f16 });
    const full = kvLayerBytes(m, { layer: 2, ctx: 32768, kv: f16 });
    assert.strictEqual(full, window * 32);
    // Below the window, both cache the context.
    assert.strictEqual(
      kvLayerBytes(m, { layer: 0, ctx: 512, kv: f16 }),
      kvLayerBytes(m, { layer: 2, ctx: 512, kv: f16 }),
    );
  });
});

describe('kvBytes', () => {
  it('the KV cache of a model is the sum of its layers (#176)', () => {
    // 48 layers × 4 heads × (128 × 2 + 128 × 2) bytes × 8192 tokens
    assert.strictEqual(kvBytes(MODEL, { ctx: 8192, kv: f16 }), 48 * 4 * 512 * 8192);
    assert.strictEqual(
      kvBytes(MODEL, { ctx: 8192, kv: f16 }),
      Arr.reduce(Arr.range(0, 47), 0, (n, layer) => n + kvLayerBytes(MODEL, { layer, ctx: 8192, kv: f16 })),
    );
  });
});

describe('computeBytes', () => {
  it('the compute buffers grow with the micro-batch, over a fixed 256 MiB (#176)', () => {
    const m = { embeddingLength: 2048, vocabSize: 151_936 };
    assert.strictEqual(computeBytes(m, 512), 512 * (2048 * 4 + 151_936 * 4) + 256 * 1024 * 1024);
    assert.strictEqual(computeBytes(512)(m), computeBytes(m, 512));
  });
});
