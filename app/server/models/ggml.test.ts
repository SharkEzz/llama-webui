import { assert, describe, it } from '@effect/vitest';
import { Array as Arr } from 'effect';
import { blockSize, fileTypeName, tensorTypeName } from './ggml.ts';

describe('the types of llama.cpp (#264)', () => {
  it('the names @huggingface/gguf knows, and those it does not have yet', () => {
    assert.deepStrictEqual([fileTypeName(15), fileTypeName(42), fileTypeName(143)], ['Q4_K_M', 'F8_E4M3', 'PTQ1_0']);
    assert.deepStrictEqual(
      [tensorTypeName(12), tensorTypeName(43), tensorTypeName(143)],
      ['Q4_K', 'F8_E4M3', 'PTQ1_0'],
    );
    assert.isUndefined(fileTypeName(999));
    assert.isUndefined(tensorTypeName(999));
  });

  it('the elements of a block', () => {
    // F16, F8_E4M3; Q4_0, MXFP4; NVFP4, Q2_0; Q1_0, PTQ1_0; Q4_K, IQ4_XS, TQ1_0; IQ4_NL.
    const sizes = Arr.map([1, 43, 2, 39, 40, 42, 41, 143, 12, 23, 34, 20], blockSize);
    assert.deepStrictEqual(sizes, [1, 1, 32, 32, 64, 64, 128, 128, 256, 256, 256, 32]);
  });
});
