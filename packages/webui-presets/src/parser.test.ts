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

  it.each([
    ['let a = gpus sort id', [2, 19, 'expected “by” after sort, not “id”']],
    ['let a = gpus where', [2, 19, 'expected a value, not the end of the line']],
    ['let it = 1', [2, 5, 'a let cannot take the name of the keyword “it”']],
    ['let a = gpus where if true then true else false', [2, 20, 'expected a value, not the keyword “if”']],
  ])('%s: a list operation that does not parse (#176)', (line, expected) => {
    const { diagnostics } = parse(`preset "x"\n${line}`);
    assert.deepStrictEqual(
      Arr.map(diagnostics, (d) => [d.line, d.column, d.message]),
      [expected],
    );
  });

  it.each([
    ['pin = 1', [2, 5, 'expected the field to pin after pin, not “=”']],
    ['flag jinja', [2, 6, 'expected a string in double quotes after flag']],
    ['flag "--a" 1', [2, 12, 'expected the end of the line, not “1”']],
    ['env "A"', [2, 8, 'expected “=” after env A, not the end of the line']],
    ['pin t = 1 when', [2, 15, 'expected a value, not the end of the line']],
    ['pin t = 1 when a b', [2, 18, 'expected the end of the line, not “b”']],
    ['ub = 1 when x', [2, 8, 'expected the end of the line, not “when”']],
    ['let when = 1', [2, 5, 'a let cannot take the name of the keyword “when”']],
  ])('%s: a pin, a flag, a variable or a guard that does not parse (#176)', (line, expected) => {
    const { diagnostics } = parse(`preset "x"\n${line}`);
    assert.deepStrictEqual(
      Arr.map(diagnostics, (d) => [d.line, d.column, d.message]),
      [expected],
    );
  });

  it('a guard ends the expression of its line (#176)', () => {
    const { program } = parse('flag "--numa" = "distribute" when cpu.numaNodes > 1');
    const st = program.statements[0];
    assert.strictEqual(st?._tag === 'Flag' && st.expr?._tag === 'String' ? st.expr.value : '', 'distribute');
    assert.strictEqual(st?._tag === 'Flag' ? st.when?._tag : '', 'Binary');
  });

  it('a list operation reads its list, then its body up to the next operation (#176)', () => {
    const { program } = parse('let a = gpus where totalMib >= 1 map it.id');
    const st = program.statements[0];
    assert.strictEqual(st?._tag === 'Let' && st.expr._tag === 'Pipe' ? st.expr.op : '', 'map');
    const list = st?._tag === 'Let' && st.expr._tag === 'Pipe' ? st.expr.list : undefined;
    assert.strictEqual(list?._tag === 'Pipe' ? list.op : '', 'where');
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
    // A chain of operators is as deep as it is long: it must not overflow what walks the tree (the formatter)
    const chain = `ub = ${Arr.join('+')(Arr.replicate('1', 30000))}`;
    assert.match(parse(chain).diagnostics[0]?.message ?? '', /nested too deeply/);
    const fields = `ub = a${Str.repeat(30000)('.b')}`;
    assert.match(parse(fields).diagnostics[0]?.message ?? '', /nested too deeply/);
    assert.deepStrictEqual(parse(`ub = ${Arr.join(' + ')(Arr.replicate('1', LIMITS.depth))}`).diagnostics, []);
    const lines = Arr.join('\n')(Arr.replicate('ub=1', 10000));
    assert.strictEqual(parse(lines).program.statements.length, 10000);
  });
});
