import { assert, describe, it } from 'vitest';
import { sizeOf } from './size';

describe('sizeOf', () => {
  it('a fixed field keeps its lines of height, the padding with them', () => {
    assert.deepStrictEqual(sizeOf({ rows: 22, fixed: true }), { '--code-height': 'calc(22 * 1.25rem + 1rem)' });
  });

  it('a field that grows has no height of its own', () => {
    assert.deepStrictEqual(sizeOf({ rows: 6, fixed: false }), {});
  });

  it('a field with a most of lines grows up to it, then scrolls', () => {
    assert.deepStrictEqual(sizeOf({ maxRows: 14, fixed: false }), { '--code-max-height': 'calc(14 * 1.25rem + 1rem)' });
  });
});
