import { assert, describe, it } from '@effect/vitest';
import { Array as Arr, String as Str } from 'effect';
import { fakeModel, hw3, NO_SOFTWARE } from '../testing/tuning.ts';
import { recommend } from './recommend.ts';

const GiB = 1024 ** 3;

describe('recommend', () => {
  it('recommend gives the estimate and the space of the preset', () => {
    const e = recommend({
      model: fakeModel({ experts: 128, expertBytesPerLayer: 2.1 * GiB }),
      hw: hw3(),
      preset: 'agent',
      mmprojBytes: 0,
      draftBytes: 0,
      software: NO_SOFTWARE,
    });
    assert.deepStrictEqual(e.space.ub, [512, 2048]);
    assert.strictEqual(e.preset, 'agent');
  });

  it('the objective of the preset drives the estimate: big spreads over every card and accepts an overflow', () => {
    const input = {
      model: fakeModel({ experts: 128, expertBytesPerLayer: 2.1 * GiB }),
      hw: hw3(),
      mmprojBytes: 0,
      draftBytes: 0,
      software: NO_SOFTWARE,
    };
    const big = recommend({ ...input, preset: 'big' });
    assert.deepStrictEqual(big.params.dev, ['CUDA0', 'CUDA1', 'Vulkan3']);
    assert.isTrue(Arr.some(big.rows, (r) => r.flag === '-ncmoe' && Str.includes('attention, norms')(r.why)));
    const chat = recommend({ ...input, preset: 'chat' });
    assert.isFalse(Arr.some(chat.rows, (r) => Str.includes('attention, norms')(r.why)));
  });

  it('on a machine without a card, the space sweeps no device (#176)', () => {
    const hw = { ...hw3(), devices: Arr.filter(hw3().devices, (d) => d.id === 'BLAS') };
    const e = recommend({
      model: fakeModel(),
      hw,
      preset: 'chat',
      mmprojBytes: 0,
      draftBytes: 0,
      software: NO_SOFTWARE,
    });
    assert.isUndefined(e.space.dev);
  });
});
