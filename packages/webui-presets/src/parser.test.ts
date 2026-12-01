import { Array as Arr, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { LIMITS } from './limits.ts';
import { parse } from './parser.ts';
import { EXAMPLE, SYNTAX, SYNTAX_ERRORS } from './testing/sources.ts';

describe('parse', () => {
  it('reads the example without a diagnostic', () => {
    const { program, diagnostics } = parse(EXAMPLE);
    assert.deepStrictEqual(diagnostics, []);
    assert.deepStrictEqual(
      Arr.map(program.statements, (s) => s._tag),
      ['Preset', 'Description', 'Let', 'Objective', 'Objective', 'Objective', 'Sweep', 'Sweep', 'Score'],
    );
  });

  it('a line that does not parse is reported and the next lines are still read', () => {
    const { program, diagnostics } = parse('preset "x"\nctxTarget = = 3\nub = 512\n');
    assert.deepStrictEqual(
      Arr.map(diagnostics, (d) => [d.line, d.column]),
      [[2, 13]],
    );
    assert.strictEqual(program.statements.length, 2);
  });

  it('each broken line of the reference program is one diagnostic, at its place', () => {
    const { program, diagnostics } = parse(SYNTAX.errors ?? '');
    assert.deepStrictEqual(
      Arr.map(diagnostics, (d) => [d.line, d.column, d.message]),
      SYNTAX_ERRORS,
    );
    // The first line and the last one read
    assert.deepStrictEqual(
      Arr.map(program.statements, (s) => s.span.line),
      [1, 24],
    );
  });

  it('pasted text means the same: CRLF, tabs, a byte order mark, no final newline (#176)', () => {
    const plain = 'preset "é"\n# café\nub = 512\n';
    const pasted = '﻿preset "é"\r\n# café\r\n\tub\t=\t512';
    assert.deepStrictEqual(
      Arr.map(parse(pasted).program.statements, (s) => s._tag),
      Arr.map(parse(plain).program.statements, (s) => s._tag),
    );
    assert.deepStrictEqual(parse(pasted).diagnostics, []);
    assert.deepStrictEqual(
      Arr.map(parse('preset "é" x').diagnostics, (d) => d.column),
      [12],
    );
    // The byte order mark takes no column, a tab takes one
    assert.deepStrictEqual(
      Arr.map(parse('﻿\tub = @').diagnostics, (d) => [d.line, d.column]),
      [[1, 7]],
    );
  });

  it('a source beyond the limits is one diagnostic, not a stack overflow (#176)', () => {
    assert.strictEqual(parse(Str.repeat(LIMITS.sourceChars + 1)('x')).diagnostics.length, 1);
    const deep = `ub = ${Str.repeat(1000)('(')}1${Str.repeat(1000)(')')}`;
    assert.match(parse(deep).diagnostics[0]?.message ?? '', /nested too deeply/);
    assert.match(parse('ub = 1e400').diagnostics[0]?.message ?? '', /not a finite number/);
    const long = `sweep ub = [${Arr.join(', ')(Arr.replicate('1', LIMITS.listLength + 1))}]`;
    assert.match(parse(long).diagnostics[0]?.message ?? '', /at most 1024 values/);
    const lines = Arr.join('\n')(Arr.replicate('ub=1', 10000));
    assert.strictEqual(parse(lines).program.statements.length, 10000);
  });
});
