import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { Expr, LetStatement, Program, Span } from './ast.ts';
import { checkRunExpr } from './checker.ts';
import { evaluate, type RunView, steps } from './eval.ts';
import { formatExpr } from './format.ts';
import { LIMITS } from './limits.ts';
import { parseExpr } from './parser.ts';

const at = (span: Span, message: string): Diagnostic => ({ message, severity: 'error', ...span });

const letsOf = (program: Program): ReadonlyArray<LetStatement> =>
  Arr.filter(program.statements, (st): st is LetStatement => st._tag === 'Let');

/** What an expression weighs once its `let`s are written out: its nodes and its levels of nesting. */
interface Size {
  readonly weight: number;
  readonly depth: number;
}

const LEAF: Size = { weight: 1, depth: 1 };

/** A node over its parts: one more node, one more level than the deepest of them. */
const over = (parts: ReadonlyArray<Size>): Size => ({
  weight: 1 + Arr.reduce(parts, 0, (n, p) => n + p.weight),
  depth: 1 + Arr.reduce(parts, 0, (n, p) => Math.max(n, p.depth)),
});

/** The size of `e`, a `let` it reads counting for its own size (`lets`): nothing is written out to count it. */
const sizeOf = (e: Expr, lets: ReadonlyMap<string, Size>): Size => {
  const s = (x: Expr): Size => sizeOf(x, lets);
  switch (e._tag) {
    case 'Name':
      return lets.get(e.name) ?? LEAF;
    case 'String':
      return { weight: e.value.length + 2, depth: 1 };
    case 'Call':
      return over(Arr.map(e.args, s));
    case 'List':
      return over(Arr.map(e.items, s));
    case 'Member':
      return over([s(e.object)]);
    case 'Unary':
      return over([s(e.operand)]);
    case 'Binary':
      return over([s(e.left), s(e.right)]);
    case 'If':
      return over([s(e.cond), s(e.ifTrue), s(e.ifFalse)]);
    case 'Pipe':
      return over([s(e.list), s(e.body)]);
    default:
      return LEAF;
  }
};

/**
 * The levels beyond which the parser refuses an expression whatever its form: each level of the tree is one of the
 * parser's, but for a comparison, and two comparisons never follow each other without one.
 */
const MAX_DEPTH = 2 * LIMITS.depth + 1;

/** `e` with each `let` it reads replaced by its expression (`lets`: each already written out). */
const inline = (e: Expr, lets: ReadonlyMap<string, Expr>): Expr => {
  const i = (x: Expr): Expr => inline(x, lets);
  switch (e._tag) {
    case 'Name':
      return lets.get(e.name) ?? e;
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
    case 'Pipe':
      return { ...e, list: i(e.list), body: i(e.body) };
    default:
      return e;
  }
};

const TG: Expr = { _tag: 'Name', name: 'tg', span: { line: 1, column: 1, length: 0 } };

/** The score of a program with its `let`s written out, as a source of its own. */
export const scoreSource = (program: Program): Result.Result<string, Diagnostic> => {
  const score = Arr.findFirst(program.statements, (st) => st._tag === 'Score');
  const expr = Option.match(score, { onNone: () => TG, onSome: (st) => st.expr });
  // Each `let` is sized and written out once, in order (it reads only those above it): a chain of them is never
  // walked in depth, and a `let` read twice is one tree, not two
  const sizes = new Map<string, Size>();
  const lets = new Map<string, Expr>();
  for (const st of letsOf(program)) {
    sizes.set(st.name, sizeOf(st.expr, sizes));
    lets.set(st.name, inline(st.expr, lets));
  }
  const size = sizeOf(expr, sizes);
  const tooLong = at(
    expr.span,
    `the score is longer than ${LIMITS.sourceChars} characters once its lets are written out`,
  );
  if (size.weight > LIMITS.sourceChars) return Result.fail(tooLong);
  if (size.depth > MAX_DEPTH) {
    return Result.fail(
      at(expr.span, `once its lets are written out, nested too deeply: at most ${LIMITS.depth} levels`),
    );
  }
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
    const r = evaluate({ expr, scope: { context: {}, run, lets: new Map(), steps: steps() } });
    // A run that is not a finite number (never one the bench stores) has no score either
    return Result.isSuccess(r) && typeof r.success === 'number' && Number.isFinite(r.success) ? r.success : null;
  };
};
