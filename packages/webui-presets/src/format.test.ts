import { Array as Arr, Option, Record as Rec } from 'effect';
import { assert, describe, it } from 'vitest';
import { format, formatExpr } from './format.ts';
import { parse, parseExpr } from './parser.ts';
import { SYNTAX, withoutSpans } from './testing/sources.ts';

const expr = (source: string) => Option.getOrThrow(parseExpr(source).expr);

describe('format', () => {
  it('keeps the parentheses that precedence and associativity need, and only those', () => {
    assert.strictEqual(formatExpr(expr('1 - (2 - 3) * -4')), '1 - (2 - 3) * -4');
    assert.strictEqual(formatExpr(expr('(1 * 2) + (3)')), '1 * 2 + 3');
    assert.strictEqual(formatExpr(expr('not (a and b) or c')), 'not (a and b) or c');
    assert.strictEqual(formatExpr(expr('(a < b) == (c<d)')), '(a < b) == (c < d)');
    assert.strictEqual(formatExpr(expr('(if a then 1 else 2) + -(-3)')), '(if a then 1 else 2) + - -3');
    assert.strictEqual(formatExpr(expr('(a + b).c . d')), '(a + b).c.d');
    assert.strictEqual(formatExpr(expr('"a \\"b\\" \\\\ c"')), '"a \\"b\\" \\\\ c"');
  });

  it('?? binds looser than or and groups to the right (#176)', () => {
    assert.strictEqual(formatExpr(expr('(a ?? 0) + 1')), '(a ?? 0) + 1');
    assert.strictEqual(formatExpr(expr('a ?? (b ?? c)')), 'a ?? b ?? c');
    assert.strictEqual(formatExpr(expr('(a ?? b) ?? c')), '(a ?? b) ?? c');
    assert.strictEqual(formatExpr(expr('a or b ?? c and d')), 'a or b ?? c and d');
    assert.strictEqual(formatExpr(expr('a ?? (if b then 1 else 2)')), 'a ?? (if b then 1 else 2)');
  });

  it('writes one statement per line and ends with a newline, without the comments', () => {
    assert.strictEqual(
      format(parse('# x\npreset   "p"  # y\n\nub=512\nsweep ub=[1,2]').program),
      'preset "p"\nub = 512\nsweep ub = [1, 2]\n',
    );
  });

  it('format then parse is the identity on every reference program', () => {
    assert.isAbove(Rec.size(SYNTAX), 4);
    Arr.forEach(Rec.toEntries(SYNTAX), ([name, source]) => {
      const { program } = parse(source);
      const again = parse(format(program));
      assert.deepStrictEqual(again.diagnostics, [], name);
      assert.deepStrictEqual(withoutSpans(again.program), withoutSpans(program), name);
    });
  });
});
