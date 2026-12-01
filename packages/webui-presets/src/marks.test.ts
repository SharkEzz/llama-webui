import { Array as Arr, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { marks } from './marks.ts';

const seen = (source: string) => Arr.map(marks(source), (m) => [m.kind, Str.substring(m.from, m.to)(source)]);

describe('marks', () => {
  it('a source is marked word by word (#176)', () => {
    const source = 'preset "x" # mine\nub = if count(gpus) > 1 then 2048 else 512\npin sm = tensor';
    assert.deepStrictEqual(seen(source), [
      ['keyword', 'preset'],
      ['string', '"x"'],
      ['comment', '# mine'],
      ['target', 'ub'],
      ['keyword', 'if'],
      ['builtin', 'count'],
      ['root', 'gpus'],
      ['number', '1'],
      ['keyword', 'then'],
      ['number', '2048'],
      ['keyword', 'else'],
      ['number', '512'],
      ['keyword', 'pin'],
      ['target', 'sm'],
    ]);
  });

  it('a line that stops the lexer keeps what came before (#176)', () => {
    assert.deepStrictEqual(
      Arr.map(marks('ub = 512 § 3\nscore = tg'), (m) => m.kind),
      ['target', 'number', 'keyword', 'root'],
    );
  });

  it('a field after a dot is not a root, a builtin name without a call is not a builtin (#176)', () => {
    assert.deepStrictEqual(seen('sweep ncmoe = around(estimate.ncmoe, 4, cpu.model)\nlet count = 1'), [
      ['keyword', 'sweep'],
      ['target', 'ncmoe'],
      ['builtin', 'around'],
      ['root', 'estimate'],
      ['number', '4'],
      ['root', 'cpu'],
      ['keyword', 'let'],
      ['number', '1'],
    ]);
  });

  it('offsets count from the start of the source, past a byte order mark and a carriage return (#176)', () => {
    const source = '﻿preset "x"\r\nub = 1';
    assert.deepStrictEqual(seen(source), [
      ['keyword', 'preset'],
      ['string', '"x"'],
      ['target', 'ub'],
      ['number', '1'],
    ]);
  });
});
