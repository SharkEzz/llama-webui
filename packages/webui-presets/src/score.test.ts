import { assert, describe, it } from 'vitest';
import { scoreFn } from './score.ts';

const RUN = { pp: 1, tg: 1, ctx: 1 };

describe('scoreFn', () => {
  it('scores a run', () => {
    assert.strictEqual(scoreFn('tg')({ pp: 1000, tg: 50, ctx: 8192 }), 50);
    assert.strictEqual(scoreFn('if ctx >= 8192 then tg else 0')({ pp: 1000, tg: 50, ctx: 4096 }), 0);
  });

  it('a score that fails scores null instead of throwing (#176)', () => {
    assert.isNull(scoreFn('tg / (pp - pp)')(RUN));
    assert.isNull(scoreFn('tg +')(RUN));
    assert.isNull(scoreFn('count(gpus)')(RUN));
    assert.isNull(scoreFn('deviceSets(["CUDA0"]) == []')(RUN));
    assert.isNull(scoreFn('"fast"')(RUN));
    assert.isNull(scoreFn('estimate.ctx')(RUN));
    assert.isNull(scoreFn('1e308 * tg * 10')(RUN));
    assert.isNull(scoreFn('')(RUN));
  });

  it('a run that is not a finite number scores null (#176)', () => {
    assert.isNull(scoreFn('tg')({ pp: 1, tg: Number.NaN, ctx: 1 }));
    assert.isNull(scoreFn('if pp > 0 then tg else 0')({ pp: 1, tg: Number.POSITIVE_INFINITY, ctx: 1 }));
  });
});
