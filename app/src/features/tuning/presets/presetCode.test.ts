import { assert, describe, it } from 'vitest';
import { presetToCode } from './presetCode';

describe('presetToCode', () => {
  it('a preset diagnostic covers at least one character', () => {
    const [d] = presetToCode('ub = foo\n', [{ line: 1, column: 6, length: 0, severity: 'error', message: 'm' }]);
    assert.deepInclude(d, { from: 5, to: 6 });
  });

  it("after a BOM and \\r\\n the offset is the parser's", () => {
    const [d] = presetToCode('﻿a = 1\r\nub = x', [{ line: 2, column: 6, length: 1, severity: 'error', message: 'm' }]);
    assert.deepInclude(d, { from: 13, to: 14 });
  });
});
