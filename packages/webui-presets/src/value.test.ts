import { Array as Arr, Option, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import type { Expr } from './ast.ts';
import { compile } from './checker.ts';
import { LIMITS } from './limits.ts';
import { CONTEXT } from './testing/context.ts';
import { MAX_VALUE_CHARS, showValue, type ValueAt, type ValueContext, valueAt } from './value.ts';
import { sym } from './values.ts';

const { estimate, ...machine } = CONTEXT;
const WITH: ValueContext = { machine, estimate: Option.some(estimate) };
const WITHOUT: ValueContext = { machine, estimate: Option.none() };

/** The value of the expression of the statement on line `line` (the last one by default). */
const at = (source: string, context: ValueContext = WITH, line?: number): Option.Option<ValueAt> => {
  const compiled = compile(`preset "x"\n${source}`);
  const statements = compiled.program.statements;
  const st = Option.getOrThrow(
    line === undefined ? Arr.last(statements) : Arr.findFirst(statements, (s) => s.span.line === line + 1),
  );
  const expr: Expr | null = 'expr' in st ? st.expr : null;
  if (expr === null) throw new Error('expected a statement with an expression');
  return valueAt(compiled, { expr, context });
};

const text = (v: Option.Option<ValueAt>): string => {
  const found = Option.getOrThrow(v);
  if (found._tag !== 'Value') throw new Error(`expected a value, got ${found._tag}`);
  return found.text;
};

describe('valueAt', () => {
  it('a value of this machine, the lets before it read (#193)', () => {
    assert.strictEqual(text(at('let n = count(gpus)\nub = n * 2')), String(CONTEXT.gpus.length * 2));
  });

  it('an expression that reads the estimate waits for one (#193)', () => {
    assert.deepStrictEqual(at('flag "-c" = estimate.ctx', WITHOUT), Option.some({ _tag: 'NeedsEstimate' } as const));
    assert.strictEqual(text(at('flag "-c" = estimate.ctx')), '32768');
  });

  it('the run has no value (#193)', () => {
    assert.isTrue(Option.isNone(at('score = tg * count(gpus)')));
  });

  it('a failure is its message, a let it reads included (#193)', () => {
    assert.deepStrictEqual(
      at('let z = 1 / (count(gpus) - count(gpus))\nub = z'),
      Option.some({ _tag: 'Failed', message: 'division by zero' } as const),
    );
  });

  it('the lets the checker kept, not a refused one (#193)', () => {
    assert.strictEqual(text(at('let gpus = 1\nub = count(gpus)')), String(CONTEXT.gpus.length));
  });

  it('an error on another line does not take the value away (#193)', () => {
    assert.strictEqual(text(at('ub = count(gpus)\npin nope = 1', WITH, 1)), String(CONTEXT.gpus.length));
  });

  it('the step budget stops a costly hover (#193)', () => {
    const v = Option.getOrThrow(at('ub = sum(range(1, 1000) map sum(range(1, 1000) map it))'));
    assert.strictEqual(v._tag, 'Failed');
    assert.include(v._tag === 'Failed' ? v.message : '', String(LIMITS.steps));
  });

  it('each hover has its own step budget, two costly hovers of the same source both have a value (#193)', () => {
    const costly = 'sum(range(1, 140) map sum(range(1, 140) map it))';
    // More than half the budget: the two at once spend it
    assert.strictEqual(Option.getOrThrow(at(`ub = ${costly} + ${costly}`))._tag, 'Failed');
    const compiled = compile(`preset "x"\nlet a = ${costly}\nub = a`);
    const st = Option.getOrThrow(Arr.last(compiled.program.statements));
    if (st._tag !== 'Objective') throw new Error('expected the objective');
    const hover = () => valueAt(compiled, { expr: st.expr, context: WITH });
    assert.strictEqual(Option.getOrThrow(hover())._tag, 'Value');
    assert.strictEqual(Option.getOrThrow(hover())._tag, 'Value');
  });

  it('a size in bytes also shows in GiB (#193)', () => {
    const v = Option.getOrThrow(at('ub = ram.totalBytes'));
    assert.deepStrictEqual(v._tag === 'Value' ? v.bytes : Option.none(), Option.some('61.0 GiB'));
    const n = Option.getOrThrow(at('ub = model.blockCount'));
    assert.deepStrictEqual(n._tag === 'Value' ? n.bytes : Option.some(''), Option.none());
  });
});

describe('showValue', () => {
  it('values in the language syntax, truncated (#193)', () => {
    assert.strictEqual(showValue(3), '3');
    // As a flag sends it: no digit rounded away (#193)
    assert.strictEqual(showValue(0.1 + 0.2), '0.30000000000000004');
    assert.strictEqual(showValue(65_498_251_264 / 3), '21832750421.333332');
    assert.strictEqual(showValue('a"b\\c'), '"a\\"b\\\\c"');
    assert.strictEqual(showValue(true), 'true');
    assert.strictEqual(showValue(null), 'unknown');
    assert.strictEqual(showValue(sym('q8_0')), 'q8_0');
    assert.strictEqual(showValue([1, 2]), '[1, 2]');
    assert.strictEqual(showValue({ a: 1, b: 'x' }), '{ a: 1, b: "x" }');
    assert.strictEqual(showValue([]), '[]');
    const long = showValue(Array.from({ length: 1000 }, (_, i) => i));
    assert.strictEqual(long.length, MAX_VALUE_CHARS);
    assert.isTrue(Str.endsWith('…')(long));
  });
});
