import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { Expr, LetStatement, Program, Span } from './ast.ts';
import { checkRunExpr } from './checker.ts';
import { evaluate, type RunView } from './eval.ts';
import { formatExpr } from './format.ts';
import { LIMITS } from './limits.ts';
import { parseExpr } from './parser.ts';

const at = (span: Span, message: string): Diagnostic => ({ message, ...span });

const letsOf = (program: Program): ReadonlyArray<LetStatement> =>
  Arr.filter(program.statements, (st): st is LetStatement => st._tag === 'Let');

/** How many nodes `e` has once its `let`s are written out, counted without writing them (they may nest). */
const weight = (e: Expr, lets: ReadonlyMap<string, Expr>, memo: Map<string, number>): number => {
  const w = (x: Expr): number => weight(x, lets, memo);
  switch (e._tag) {
    case 'Name': {
      const local = lets.get(e.name);
      if (local === undefined) return 1;
      const known = memo.get(e.name);
      if (known !== undefined) return known;
      const n = w(local);
      memo.set(e.name, n);
      return n;
    }
    case 'String':
      return e.value.length + 2;
    case 'Call':
      return 1 + Arr.reduce(e.args, 0, (n, x) => n + w(x));
    case 'List':
      return 1 + Arr.reduce(e.items, 0, (n, x) => n + w(x));
    case 'Member':
      return 1 + w(e.object);
    case 'Unary':
      return 1 + w(e.operand);
    case 'Binary':
      return 1 + w(e.left) + w(e.right);
    case 'If':
      return 1 + w(e.cond) + w(e.ifTrue) + w(e.ifFalse);
    default:
      return 1;
  }
};

/** `e` with each `let` it reads replaced by its expression, itself written out. */
const inline = (e: Expr, lets: ReadonlyMap<string, Expr>): Expr => {
  const i = (x: Expr): Expr => inline(x, lets);
  switch (e._tag) {
    case 'Name': {
      const local = lets.get(e.name);
      return local === undefined ? e : i(local);
    }
    case 'Call':
      return { ...e, args: Arr.map(e.args, i) };
    case 'List':
      return { ...e, items: Arr.map(e.items, i) };
    case 'Member':
      return { ...e, object: i(e.object) };
    case 'Unary':
      return { ...e, operand: i(e.operand) };
    case 'Binary':
      return { ...e, left: i(e.left), right: i(e.right) };
    case 'If':
      return { ...e, cond: i(e.cond), ifTrue: i(e.ifTrue), ifFalse: i(e.ifFalse) };
    default:
      return e;
  }
};

const TG: Expr = { _tag: 'Name', name: 'tg', span: { line: 1, column: 1, length: 0 } };

/** The score of a program with its `let`s written out, as a source of its own. */
export const scoreSource = (program: Program): Result.Result<string, Diagnostic> => {
  const score = Arr.findFirst(program.statements, (st) => st._tag === 'Score');
  const expr = Option.match(score, { onNone: () => TG, onSome: (st) => st.expr });
  const lets = new Map(Arr.map(letsOf(program), (st) => [st.name, st.expr] as const));
  const tooLong = at(
    expr.span,
    `the score is longer than ${LIMITS.sourceChars} characters once its lets are written out`,
  );
  if (weight(expr, lets, new Map()) > LIMITS.sourceChars) return Result.fail(tooLong);
  const text = formatExpr(inline(expr, lets));
  if (text.length > LIMITS.sourceChars) return Result.fail(tooLong);
  // Written out, a score may nest deeper than the parser reads: the snapshot must read back
  return Option.match(Arr.head(parseExpr(text).diagnostics), {
    onNone: () => Result.succeed(text),
    onSome: (d) => Result.fail(at(expr.span, `once its lets are written out, ${d.message}`)),
  });
};

export type ScoreFn = (run: RunView) => number | null;

const unranked: ScoreFn = () => null;

/** The score of a snapshot. A source that does not compile, or that reads anything but `pp`, `tg` and `ctx`, scores null. */
export const scoreFn = (source: string): ScoreFn => {
  const parsed = parseExpr(source);
  if (Option.isNone(parsed.expr) || parsed.diagnostics.length > 0) return unranked;
  const expr = parsed.expr.value;
  if (checkRunExpr(expr).length > 0) return unranked;
  return (run) => {
    const r = evaluate({ expr, scope: { context: {}, run, lets: new Map() } });
    return Result.isSuccess(r) && typeof r.success === 'number' ? r.success : null;
  };
};
