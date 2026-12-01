import { Array as Arr, Option, Record as Rec, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { compile } from './checker.ts';
import { resolveObjective } from './resolve.ts';
import { CONTEXT } from './testing/context.ts';
import { CHECK, CHECK_EXPECTED, EXAMPLE, expectedOf } from './testing/sources.ts';

const messages = (source: string) => Arr.map(compile(source).diagnostics, (d) => d.message);

describe('compile', () => {
  it('the example checks', () => {
    const c = compile(EXAMPLE);
    assert.deepStrictEqual(c.diagnostics, []);
    assert.isTrue(c.ok);
    assert.deepStrictEqual([c.name, c.description], ['Coding agent', 'Long prompts on a machine with several cards']);
  });

  it.each([
    ['ctxTarget = estimate.ctx', 'ctxTarget is set before the estimate: it cannot read estimate'],
    ['ub = tg', 'ub is set before the run: it cannot read tg'],
    ['sweep ub = [tg]', 'sweep is set before the run: it cannot read tg'],
    ['score = tg + estimate.ncmoe', 'the score reads the run only (pp, tg, ctx): it cannot read estimate'],
    ['let n = count(gpus)\nscore = tg * n', 'the score reads the run only (pp, tg, ctx): n reads gpus'],
    ['kvPreferred = q4_0', 'expected f16 or q8_0'],
    ['placement = gpuz', 'unknown name or value “gpuz”'],
    ['ub = if 1 then 2 else 3', 'expected a boolean'],
    ['ub = ram.free', 'ram has no field free'],
    ['ub = count(1)', 'count: expected a list'],
    ['ub = around(1, 2)', 'around takes 3 values'],
    ['sweep ncmoe = 4', 'sweep takes a list'],
    ['sweep nope = [1]', 'unknown field “nope”'],
    ['let gpus = 1', 'gpus is already defined'],
    ['ub = 512\nub = 1024', 'ub is already set on line 2'],
  ])('%s is refused: %s', (lines, message) => {
    assert.deepStrictEqual(messages(`preset "x"\n${lines}`), [message]);
  });

  it('a program without a preset statement is refused on line 1', () => {
    const c = compile('ub = 512\n');
    assert.isFalse(c.ok);
    assert.deepStrictEqual(
      Arr.map(c.diagnostics, (d) => [d.line, d.column, d.message]),
      [[1, 1, 'a preset needs a name: preset "…"']],
    );
  });

  it('the diagnostics of the parser and of the checker come in source order', () => {
    const c = compile('preset "x"\nub = gpuz\nctxMin = = 1\nplacement = 1\n');
    assert.deepStrictEqual(
      Arr.map(c.diagnostics, (d) => d.line),
      [2, 3, 4],
    );
  });

  it('a let nothing reads is a warning, and the preset still resolves (#176)', () => {
    const p = compile('preset "x"\nlet a = 1\nlet b = 2\nub = b');
    assert.deepStrictEqual(p.diagnostics, [
      { message: 'a is never read', severity: 'warning', line: 2, column: 5, length: 1 },
    ]);
    assert.isTrue(p.ok);
    assert.isTrue(Result.isSuccess(resolveObjective({ preset: p, context: CONTEXT })));
  });

  it('an error carries its severity (#176)', () => {
    assert.strictEqual(compile('preset "x"\nub = "a"').diagnostics[0]?.severity, 'error');
  });

  it.each([
    [
      'ub = first(gpus).pcieGen',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'placement = if first(gpus).p2p then wide else auto',
      'first(gpus).p2p may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'ub = if first(gpus).pcieGen == 4 then 1 else 2',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'ub = -first(gpus).pcieGen',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    ['ub = first(gpus).pcieGen ?? "a"', 'expected a number', 'error'],
    ['ub = first(gpus).nope ?? 1', 'first(gpus) has no field nope', 'error'],
    ['let a = 1 ?? 2\nub = a', '?? has no effect: 1 is always known', 'warning'],
    [
      'let k = known(cpu.model)\nplacement = if k then wide else auto',
      'known has no effect: cpu.model is always known',
      'warning',
    ],
  ])('%s: a value that may be unknown (#176)', (line, message, severity) => {
    const d = compile(`preset "x"\n${line}`).diagnostics;
    assert.deepStrictEqual(
      Arr.map(d, (x) => [x.message, x.severity]),
      [[message, severity]],
    );
  });

  it('each reference program gives its diagnostics, at their place', () => {
    assert.isAbove(Rec.size(CHECK), 9);
    Arr.forEach(Rec.toEntries(CHECK), ([name, source]) => {
      const expected = Rec.get(CHECK_EXPECTED, name);
      assert.isTrue(Option.isSome(expected), `${name}.expected.json`);
      assert.deepStrictEqual(
        Arr.map(compile(source).diagnostics, expectedOf),
        Option.getOrThrow(expected).diagnostics,
        name,
      );
    });
  });
});
