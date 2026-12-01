import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Result } from 'effect';
import type { Binary, Expr, Span } from './ast.ts';
import { BUILTINS } from './builtins.ts';
import type { PresetContext } from './context.ts';
import { equals, isRecord, sym, type Value } from './values.ts';

/** What the score reads of a run. */
export interface RunView {
  readonly pp: number;
  readonly tg: number;
  readonly ctx: number;
}

/** What an expression is evaluated with: the context known so far, the run (for the score), the `let`s so far. */
export interface Scope {
  readonly context: Partial<PresetContext>;
  readonly run?: RunView;
  readonly lets: ReadonlyMap<string, Value>;
}

type Evaluated = Result.Result<Value, Diagnostic>;

const failAt = (span: Span, message: string): Result.Result<never, Diagnostic> =>
  Result.fail({ message, severity: 'error', ...span });

const RUN_ROOTS: ReadonlyArray<string> = ['pp', 'tg', 'ctx'];
const CONTEXT_ROOTS: ReadonlyArray<string> = ['devices', 'gpus', 'cpu', 'ram', 'model', 'estimate'];

const name = (scope: Scope, e: Expr & { readonly _tag: 'Name' }): Evaluated => {
  const local = scope.lets.get(e.name);
  if (local !== undefined) return Result.succeed(local);
  if (Arr.contains(RUN_ROOTS, e.name) || Arr.contains(CONTEXT_ROOTS, e.name)) {
    const roots: Readonly<Record<string, Value | undefined>> = { ...scope.context, ...scope.run };
    const root = roots[e.name];
    return root === undefined ? failAt(e.span, `${e.name} is not known yet`) : Result.succeed(root);
  }
  return Result.succeed(sym(e.name));
};

const number = (v: Value): number => (typeof v === 'number' ? v : Number.NaN);
const finite = (n: number, span: Span): Evaluated =>
  Number.isFinite(n) ? Result.succeed(n) : failAt(span, 'the result is not a finite number');

const arithmetic = (op: Binary['op'], a: number, b: number, span: Span): Evaluated => {
  switch (op) {
    case '+':
      return finite(a + b, span);
    case '-':
      return finite(a - b, span);
    case '*':
      return finite(a * b, span);
    case '/':
      return b === 0 ? failAt(span, 'division by zero') : finite(a / b, span);
    case '%':
      return b === 0 ? failAt(span, 'division by zero') : finite(a % b, span);
    case '<':
      return Result.succeed(a < b);
    case '<=':
      return Result.succeed(a <= b);
    case '>':
      return Result.succeed(a > b);
    default:
      return Result.succeed(a >= b);
  }
};

const binary = (scope: Scope, e: Binary): Evaluated =>
  Result.flatMap(walk(scope, e.left), (left) => {
    // `??` reads its right side only when its left side is unknown
    if (e.op === '??') return left === null ? walk(scope, e.right) : Result.succeed(left);
    // `and` and `or` read their right side only when it decides
    if (e.op === 'and' && left === false) return Result.succeed(false);
    if (e.op === 'or' && left === true) return Result.succeed(true);
    return Result.flatMap(walk(scope, e.right), (right) => {
      switch (e.op) {
        case 'and':
        case 'or':
          return Result.succeed(right === true);
        case '==':
          return Result.succeed(equals(left, right));
        case '!=':
          return Result.succeed(!equals(left, right));
        default:
          return arithmetic(e.op, number(left), number(right), e.opSpan);
      }
    });
  });

const all = (scope: Scope, es: ReadonlyArray<Expr>): Result.Result<ReadonlyArray<Value>, Diagnostic> =>
  Arr.reduce(es, Result.succeed([]) as Result.Result<ReadonlyArray<Value>, Diagnostic>, (acc, e) =>
    Result.flatMap(acc, (values) => Result.map(walk(scope, e), (v) => Arr.append(values, v))),
  );

function walk(scope: Scope, e: Expr): Evaluated {
  switch (e._tag) {
    case 'Number':
    case 'String':
    case 'Boolean':
      return Result.succeed(e.value);
    case 'Name':
      return name(scope, e);
    case 'List':
      return all(scope, e.items);
    case 'Member':
      return Result.flatMap(walk(scope, e.object), (object) => {
        // A field read through an unknown record is unknown
        if (object === null) return Result.succeed(null);
        const field = isRecord(object) ? object[e.field] : undefined;
        return field === undefined ? failAt(e.span, `${e.field} is not known`) : Result.succeed(field);
      });
    case 'Call': {
      const builtin = BUILTINS[e.callee];
      if (builtin === undefined) return failAt(e.span, `unknown function “${e.callee}”`);
      return Result.flatMap(all(scope, e.args), (args) => builtin({ args, context: scope.context, span: e.span }));
    }
    case 'Unary':
      return Result.flatMap(walk(scope, e.operand), (v) =>
        e.op === 'not' ? Result.succeed(v !== true) : finite(-number(v), e.span),
      );
    case 'Binary':
      return binary(scope, e);
    case 'If':
      return Result.flatMap(walk(scope, e.cond), (cond) => walk(scope, cond === true ? e.ifTrue : e.ifFalse));
  }
}

/** Evaluates a checked expression; a failure is one diagnostic at the expression that failed. */
export const evaluate = (o: { readonly expr: Expr; readonly scope: Scope }): Evaluated => walk(o.scope, o.expr);
