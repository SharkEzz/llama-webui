import { Array as Arr } from 'effect';
import { describe, expect, test } from 'vitest';
import type { ModelInfo } from '../models/gguf.ts';
import { fakeModel } from '../testing/tuning.ts';
import { tensorSplit } from './tensorSplit.ts';

const Q6_K = 14;
const Q4_0 = 2;
const EVEN = [1 / 3, 1 / 3, 1 / 3];

/** 6 dense layers of 8 heads of 256 elements, the output of the attention and the feed-forward in `dtype`. */
const model = (more: Partial<ModelInfo> = {}, dtype = Q4_0): ModelInfo => {
  const base = fakeModel({ layers: 6 });
  const tensor = (name: string) => ({ name, shape: [2048, 2048], dtype, offset: 0, bytes: 1 });
  return {
    ...base,
    headCount: 8,
    headCounts: Arr.replicate(8, 6),
    headCountKv: Arr.replicate(8, 6),
    keyLength: 256,
    keyLengthSwa: 256,
    tensors: Arr.flatMap(Arr.range(0, 5), (l) => [
      tensor(`blk.${l}.attn_output.weight`),
      tensor(`blk.${l}.ffn_down.weight`),
    ]),
    ...more,
  };
};

const partsOf = (info: ModelInfo, shares: ReadonlyArray<number> = EVEN) => {
  const split = tensorSplit({ model: info, shares });
  return (name: string, layer: number | null, shape: ReadonlyArray<number> = [2048, 2048]) =>
    split.tensor({ name, shape }, layer);
};

describe('tensorSplit', () => {
  test('cuts the attention between whole heads, from another card at each layer', () => {
    const parts = partsOf(model());
    expect(parts('blk.0.attn_q.weight', 0)).toStrictEqual([2 / 8, 3 / 8, 3 / 8]);
    expect(parts('blk.1.attn_q.weight', 1)).toStrictEqual([3 / 8, 2 / 8, 3 / 8]);
    expect(parts('blk.2.attn_output.weight', 2)).toStrictEqual([3 / 8, 3 / 8, 2 / 8]);
    expect(parts('blk.3.attn_k.weight', 3)).toStrictEqual([2 / 8, 3 / 8, 3 / 8]);
  });

  test('leaves on one card the heads that share a single key', () => {
    const split = tensorSplit({ model: model({ headCountKv: Arr.replicate(1, 6) }), shares: EVEN });
    expect(Arr.map(Arr.range(0, 3), split.cache)).toStrictEqual([
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
  });

  test('a layer that reads the cache of an earlier one has its heads where that cache is', () => {
    const shared = { headCountKv: Arr.replicate(1, 6), sharedKvLayers: [false, false, false, false, true, true] };
    const swaLayers = [true, false, true, false, true, false];
    // Layer 4 reads the cache of layer 2, layer 5 that of layer 3
    const parts = partsOf(model({ ...shared, swaLayers }));
    expect(parts('blk.4.attn_q.weight', 4)).toStrictEqual(parts('blk.2.attn_q.weight', 2));
    expect(parts('blk.5.attn_q.weight', 5)).toStrictEqual(parts('blk.3.attn_q.weight', 3));
    // Gemma 4 counts from its last caches: those of layers 2 and 3 start from the first card, and end on the last
    const gemma = partsOf(model({ ...shared, swaLayers, arch: 'gemma4' }));
    expect(gemma('blk.5.attn_q.weight', 5)).toStrictEqual([0, 0, 1]);
    expect(gemma('blk.4.attn_q.weight', 4)).toStrictEqual([0, 0, 1]);
    expect(gemma('blk.1.attn_q.weight', 1)).toStrictEqual([1, 0, 0]);
  });

  test('follows the shares of -ts', () => {
    const parts = partsOf(model(), [0.4, 0.2, 0.4]);
    expect(parts('blk.0.attn_q.weight', 0)).toStrictEqual([3 / 8, 1 / 8, 4 / 8]);
    expect(parts('output.weight', null)).toStrictEqual([0.4, 0.2, 0.4]);
    // 0.1 + 0.7 is just under 0.8: 4 of 5 groups of rows, not 3
    const tenths = partsOf(model(), [0.1, 0.7, 0.2]);
    expect(tenths('blk.0.ffn_up.weight', 0, [2048, 640])).toStrictEqual([0, 4 / 5, 1 / 5]);
  });

  test('cuts the feed-forward on 128 rows, or on a block of its type when it is larger', () => {
    expect(partsOf(model())('blk.0.ffn_up.weight', 0, [2048, 1024])).toStrictEqual([2 / 8, 3 / 8, 3 / 8]);
    expect(partsOf(model({}, Q6_K))('blk.0.ffn_up.weight', 0, [2048, 1024])).toStrictEqual([1 / 4, 1 / 4, 2 / 4]);
    // The width is the first dimension of the one that goes back down
    expect(partsOf(model())('blk.0.ffn_down.weight', 0, [1024, 2048])).toStrictEqual([2 / 8, 3 / 8, 3 / 8]);
  });

  test('copies on every card what it does not cut', () => {
    const parts = partsOf(model());
    for (const [name, layer] of [
      ['token_embd.weight', null],
      ['output_norm.weight', null],
      ['per_layer_model_proj.weight', null],
      ['blk.0.attn_norm.weight', 0],
      ['blk.0.attn_output.bias', 0],
      ['blk.0.inp_gate.weight', 0],
      ['blk.0.ffn_gate_inp.weight', 0],
      ['blk.0.ffn_up_shexp.weight', 0],
    ] as const)
      expect(parts(name, layer)).toStrictEqual([1, 1, 1]);
  });

  test('gives each card its share of the linear attention of a recurrent layer', () => {
    const parts = partsOf(model({ recurrentLayers: Arr.replicate(true, 6) }));
    expect(parts('blk.0.attn_qkv.weight', 0)).toStrictEqual(EVEN);
    expect(parts('blk.0.ssm_out.weight', 0)).toStrictEqual(EVEN);
  });
});
