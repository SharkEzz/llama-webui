// The writing out of a score as a snapshot keeps it: its `let`s written out, and every part that reads neither the
// run nor an item replaced by its value on the context of the sweep's creation.
import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { Expr, Program, Span } from './ast.ts';
import { scoreParts } from './checker.ts';
import type { Stage1Context } from './context.ts';
import { evaluator } from './eval.ts';
import { LIMITS } from './limits.ts';
import { isList, isSym, type Value } from './values.ts';

/**
 * The levels beyond which the parser refuses an expression whatever its form: each level of the tree is one of the
 * parser's, but for a comparison, and two comparisons never follow each other without one.
 */
const MAX_DEPTH = 2 * LIMITS.depth + 1;

const at = (span: Span, message: string): Diagnostic => ({ message, severity: 'error', ...span });

/** The score of a program, `tg` without one. */
export const scoreOf = (program: Program): Expr =>
  Option.match(
    Arr.findFirst(program.statements, (st) => st._tag === 'Score'),
    {
      onNone: (): Expr => ({ _tag: 'Name', name: 'tg', span: { line: 1, column: 1, length: 0 } }),
      onSome: (st) => st.expr,
    },
  );

/**
 * The score of a checked program, written out top down with one step budget: a frozen part becomes its value; an `if`
 * whose condition is frozen, or decided by its frozen parts, becomes its branch; `and` and `or` whose left side is frozen become the boolean it decides,
 * or their right side; `??` whose left side is frozen becomes its value, or its right side when it is unknown. What is
 * written is weighed as it is written: past `LIMITS.sourceChars` nodes and characters, or `MAX_DEPTH` levels, it stops
 * with a diagnostic, never building a huge tree.
 */
export const writeScore = (o: {
  readonly program: Program;
  readonly context: Stage1Context;
}): Result.Result<Expr, Diagnostic> => {
  const score = scoreOf(o.program);
  const { frozen, lets } = scoreParts(o.program);
  const { diagnostics, value } = evaluator({ program: o.program, context: o.context, stage: 1 });
  let weight = 0;
  let failure: Option.Option<Diagnostic> = Option.none();
  const fail = (d: Diagnostic): Expr => {
    if (Option.isNone(failure)) failure = Option.some(d);
    return score;
  };
  const tooLong = (): Expr =>
    fail(at(score.span, `the score is longer than ${LIMITS.sourceChars} characters once its lets are written out`));
  /** Counts `n` more for the written score; false once it is too long. */
  const weigh = (n: number): boolean => {
    weight += n;
    return weight <= LIMITS.sourceChars;
  };
  /** A value as source: a number (negative under a unary minus), a boolean, a string, a symbol, a list of those. */
  const source = (v: Value, span: Span): Expr => {
    if (typeof v === 'number') {
      if (!weigh(String(v).length)) return tooLong();
      return v < 0
        ? { _tag: 'Unary', op: '-', operand: { _tag: 'Number', value: -v, span }, span }
        : { _tag: 'Number', value: Object.is(v, -0) ? 0 : v, span };
    }
    if (typeof v === 'boolean') return weigh(1) ? { _tag: 'Boolean', value: v, span } : tooLong();
    if (typeof v === 'string') return weigh(v.length + 2) ? { _tag: 'String', value: v, span } : tooLong();
    if (v !== null && isSym(v)) return weigh(1) ? { _tag: 'Name', name: v.name, span } : tooLong();
    if (isList(v)) {
      if (!weigh(1)) return tooLong();
      const items: Array<Expr> = [];
      for (const item of v) {
        items.push(source(item, span));
        if (Option.isSome(failure)) return score;
      }
      return { _tag: 'List', items, span };
    }
    // The checker keeps nothing else for the ranking
    return fail(at(span, 'the score cannot keep this value for the ranking'));
  };
  const valueOf = (e: Expr): Option.Option<Value> => {
    const v = value(e);
    if (Option.isNone(v)) {
      Option.map(Arr.head(diagnostics), (d) => fail(d));
      if (Option.isNone(failure)) fail(at(e.span, 'the score cannot be written out'));
    }
    return v;
  };
  const write = (start: Expr, depth: number): Expr => {
    if (Option.isSome(failure)) return score;
    // A name that reads a `let` of the run: its expression in its place (a loop: a chain of them is not a recursion)
    let e = start;
    for (let next = lets.get(e); next !== undefined && !frozen.has(e); next = lets.get(e)) e = next;
    if (depth > MAX_DEPTH) {
      return fail(at(score.span, `once its lets are written out, nested too deeply: at most ${LIMITS.depth} levels`));
    }
    if (frozen.has(e)) {
      // A literal stays as it is written
      if (e._tag === 'Number' || e._tag === 'String' || e._tag === 'Boolean') {
        return weigh(e._tag === 'String' ? e.value.length + 2 : 1) ? e : tooLong();
      }
      return Option.match(valueOf(e), { onNone: () => score, onSome: (v) => source(v, e.span) });
    }
    if (!weigh(1)) return tooLong();
    const w = (x: Expr): Expr => write(x, depth + 1);
    switch (e._tag) {
      case 'Call':
        return { ...e, args: Arr.map(e.args, w) };
      case 'List':
        return { ...e, items: Arr.map(e.items, w) };
      case 'Member':
        return { ...e, object: w(e.object) };
      case 'Unary':
        return { ...e, operand: w(e.operand) };
      case 'If': {
        if (frozen.has(e.cond)) {
          return Option.match(valueOf(e.cond), {
            onNone: () => score,
            onSome: (c) => write(c === true ? e.ifTrue : e.ifFalse, depth),
          });
        }
        // A condition its frozen parts decide (`true or tg > 10`) leaves its branch too
        const cond = w(e.cond);
        if (cond._tag === 'Boolean') return write(cond.value ? e.ifTrue : e.ifFalse, depth);
        return { ...e, cond, ifTrue: w(e.ifTrue), ifFalse: w(e.ifFalse) };
      }
      case 'Binary': {
        if (frozen.has(e.left) && (e.op === 'and' || e.op === 'or' || e.op === '??')) {
          const left = valueOf(e.left);
          if (Option.isNone(left)) return score;
          const l = left.value;
          if (e.op === '??') return l === null ? write(e.right, depth) : source(l, e.left.span);
          // `false and …` is false, `true or …` true; otherwise the right side decides
          if ((e.op === 'and' && l === false) || (e.op === 'or' && l === true)) return source(l, e.left.span);
          return write(e.right, depth);
        }
        return { ...e, left: w(e.left), right: w(e.right) };
      }
      case 'Pipe':
        return { ...e, list: w(e.list), body: w(e.body) };
      default:
        return e;
    }
  };
  const written = write(score, 1);
  return Option.match(failure, { onNone: () => Result.succeed(written), onSome: Result.fail });
};
