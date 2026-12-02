import type { Diagnostic, ScoredRun } from '@llama-webui/shared';
import { Array as Arr, Option, Order, Record as Rec, Result } from 'effect';
import { dual } from 'effect/Function';
import type { Binary, Expr, LetStatement, Pipe, Program, Span } from './ast.ts';
import { BUILTINS } from './builtins.ts';
import { type PresetContext, ROOT_STAGES, RUN_ROOTS, type Stage } from './context.ts';
import { LIMITS } from './limits.ts';
import { SIGNATURES } from './signatures.ts';
import { equals, isList, isRecord, sym, type Value } from './values.ts';

/** What the score reads of a run. */
export type RunView = ScoredRun;

/** What is left of the step budget of a resolution or a scored run: below 0 once it is spent. */
export interface Steps {
  left: number;
}

/** A fresh budget: `LIMITS.steps`. */
export const steps = (): Steps => ({ left: LIMITS.steps });

/**
 * What an expression is evaluated with: the context known so far, the run (for the score), the `let`s so far, the
 * item of the innermost `where`, `map` or `sort by`, and the step budget, shared by everything one resolution evaluates.
 */
export interface Scope {
  readonly context: Partial<PresetContext>;
  readonly run?: RunView;
  /** Each `let` evaluated so far: its value, or the diagnostic it failed with, which a read of it fails with. */
  readonly lets: ReadonlyMap<string, Result.Result<Value, Diagnostic>>;
  readonly item?: Value;
  readonly steps: Steps;
}

type Evaluated = Result.Result<Value, Diagnostic>;

const failAt = (span: Span, message: string): Result.Result<never, Diagnostic> =>
  Result.fail({ message, severity: 'error', ...span });

const CONTEXT_ROOTS: ReadonlyArray<string> = ['devices', 'gpus', 'cpu', 'ram', 'model', 'software', 'estimate'];

const BUDGET = `the preset takes more than ${LIMITS.steps} steps to evaluate`;

/** Takes `n` steps of the budget; once it is spent, every evaluation fails at once. */
const spend = (scope: Scope, n: number, span: Span): Result.Result<void, Diagnostic> => {
  if (scope.steps.left < n) {
    scope.steps.left = -1;
    return failAt(span, BUDGET);
  }
  scope.steps.left -= n;
  return Result.void;
};

/** The items of a list value (a list's length, as a builtin reads it). */
const lengthOf = (v: Value | undefined): number => (isList(v) ? v.length : 0);

const name = (scope: Scope, e: Expr & { readonly _tag: 'Name' }): Evaluated => {
  // A field of the item, by its bare name, before a `let`, a root or a symbol
  const item = scope.item;
  if (item !== undefined && item !== null && isRecord(item) && Rec.has(item, e.name)) {
    const field = item[e.name];
    if (field !== undefined) return Result.succeed(field);
  }
  const local = scope.lets.get(e.name);
  if (local !== undefined) return local;
  if (Arr.contains(RUN_ROOTS as ReadonlyArray<string>, e.name) || Arr.contains(CONTEXT_ROOTS, e.name)) {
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

/** The items of a list a body keeps (`where`), changes (`map`) or orders (`sort by`, ascending and stable). */
const pipe = (scope: Scope, e: Pipe): Evaluated =>
  Result.flatMap(walk(scope, e.list), (list) => {
    const items = isList(list) ? list : [];
    const bodies: Array<Value> = [];
    for (const item of items) {
      const r = walk({ ...scope, item }, e.body);
      if (Result.isFailure(r)) return r;
      bodies.push(r.success);
    }
    switch (e.op) {
      case 'where':
        return Result.succeed(Arr.filter(items, (_, i) => bodies[i] === true));
      case 'map':
        return bodies.length > LIMITS.listLength
          ? failAt(e.span, `a list holds at most ${LIMITS.listLength} values`)
          : Result.succeed(bodies);
      case 'sortBy': {
        const keyed = Arr.map(items, (item, i) => ({ item, key: bodies[i] ?? 0 }));
        const byKey = Order.mapInput(Order.Number, (k: (typeof keyed)[number]) =>
          typeof k.key === 'number' ? k.key : 0,
        );
        const byText = Order.mapInput(Order.String, (k: (typeof keyed)[number]) =>
          typeof k.key === 'string' ? k.key : '',
        );
        // `Arr.sort` is stable: equal keys keep their order
        return Result.succeed(Arr.map(Arr.sort(keyed, Order.combine(byKey, byText)), (k) => k.item));
      }
    }
  });

function walk(scope: Scope, e: Expr): Evaluated {
  const step = spend(scope, 1, e.span);
  if (Result.isFailure(step)) return Result.fail(step.failure);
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
      // A step per item of the lists the builtin reads, then per item of the list it builds
      return Result.flatMap(all(scope, e.args), (args) =>
        Result.flatMap(
          spend(
            scope,
            Arr.reduce(args, 0, (n, a) => n + lengthOf(a)),
            e.span,
          ),
          () =>
            Result.flatMap(builtin({ args, context: scope.context, span: e.span }), (v) =>
              Result.map(spend(scope, lengthOf(v), e.span), () => v),
            ),
        ),
      );
    }
    case 'Unary':
      return Result.flatMap(walk(scope, e.operand), (v) =>
        e.op === 'not' ? Result.succeed(v !== true) : finite(-number(v), e.span),
      );
    case 'Binary':
      return binary(scope, e);
    case 'If':
      return Result.flatMap(walk(scope, e.cond), (cond) => walk(scope, cond === true ? e.ifTrue : e.ifFalse));
    case 'Pipe':
      return pipe(scope, e);
    case 'It':
      return scope.item === undefined
        ? failAt(e.span, 'it is the item of where, map and sort by: there is none here')
        : Result.succeed(scope.item);
  }
}

/** Evaluates a checked expression; a failure is one diagnostic at the expression that failed. */
export const evaluate = (o: { readonly expr: Expr; readonly scope: Scope }): Evaluated => walk(o.scope, o.expr);

/** The `let`s, `let` names a statement reads. */
const namesIn = (e: Expr): ReadonlyArray<string> => {
  switch (e._tag) {
    case 'Name':
      return [e.name];
    case 'Call':
      return Arr.flatMap(e.args, namesIn);
    case 'List':
      return Arr.flatMap(e.items, namesIn);
    case 'Member':
      return namesIn(e.object);
    case 'Unary':
      return namesIn(e.operand);
    case 'Binary':
      return [...namesIn(e.left), ...namesIn(e.right)];
    case 'If':
      return [...namesIn(e.cond), ...namesIn(e.ifTrue), ...namesIn(e.ifFalse)];
    // A field of the item read by its bare name counts like a name: at worst a `let` it hides is waited for
    case 'Pipe':
      return [...namesIn(e.list), ...namesIn(e.body)];
    default:
      return [];
  }
};

/** The highest stage an expression of a checked program reads, `let`s and builtins included. */
const stageIn = (e: Expr, lets: ReadonlyMap<string, Stage>): Stage => {
  const calls = (x: Expr): ReadonlyArray<Stage> => {
    switch (x._tag) {
      case 'Call':
        return [SIGNATURES[x.callee]?.stage ?? 0, ...Arr.flatMap(x.args, calls)];
      case 'List':
        return Arr.flatMap(x.items, calls);
      case 'Member':
        return calls(x.object);
      case 'Unary':
        return calls(x.operand);
      case 'Binary':
        return [...calls(x.left), ...calls(x.right)];
      case 'If':
        return [...calls(x.cond), ...calls(x.ifTrue), ...calls(x.ifFalse)];
      case 'Pipe':
        return [...calls(x.list), ...calls(x.body)];
      default:
        return [];
    }
  };
  const names = Arr.map(namesIn(e), (n) => lets.get(n) ?? ROOT_STAGES[n] ?? 0);
  return Arr.reduce([...names, ...calls(e)], 0 as Stage, (max, s) => (s > max ? s : max));
};

export const letsOf = (program: Program): ReadonlyArray<LetStatement> =>
  Arr.filter(program.statements, (st): st is LetStatement => st._tag === 'Let');

/** The stage of each `let` of a program: of each statement, and by name as a later read finds it. */
interface LetStages {
  readonly of: ReadonlyMap<LetStatement, Stage>;
  readonly named: ReadonlyMap<string, Stage>;
}

// The let stages of each program asked about: every resolution of a preset and every hover of a source ask again
const knownStages = new WeakMap<Program, LetStages>();

/** The stage of each `let` of a program, in order: what its expression reads, `let`s before it followed. */
const letStages = (program: Program): LetStages => {
  const known = knownStages.get(program);
  if (known !== undefined) return known;
  const of = new Map<LetStatement, Stage>();
  const named = new Map<string, Stage>();
  for (const st of letsOf(program)) {
    const stage = stageIn(st.expr, named);
    of.set(st, stage);
    named.set(st.name, stage);
  }
  const stages = { of, named };
  knownStages.set(program, stages);
  return stages;
};

/** The highest stage an expression of a checked program reads (3: the run), its `let`s and builtins included. */
export const stageOf: {
  (expr: Expr): (program: Program) => Stage;
  (program: Program, expr: Expr): Stage;
} = dual(2, (program: Program, expr: Expr): Stage => stageIn(expr, letStages(program).named));

/**
 * What a stage evaluates with: its diagnostics, and the value of an expression. Everything it evaluates shares one
 * step budget: once it is spent, nothing more is evaluated and the budget's diagnostic is the last one.
 */
export interface Evaluator {
  readonly diagnostics: Array<Diagnostic>;
  /** `e`'s value; none when it fails (its failure, or that of a `let` it reads, is then reported once). */
  readonly value: (e: Expr) => Option.Option<Value>;
  /** `e`'s value or its failure, reported nowhere; the budget's failure once it is spent. */
  readonly result: (e: Expr) => Result.Result<Value, Diagnostic>;
}

/**
 * Evaluates the `let`s of a stage up to `stage` once, in order (a chain of them never recurses), keeping a failure
 * instead of reporting it: it is reported when a statement evaluated reads the `let`, directly or through others.
 */
export const evaluator = (o: {
  readonly program: Program;
  readonly context: Partial<PresetContext>;
  readonly stage: Stage;
}): Evaluator => {
  const { program, context, stage } = o;
  const stages = letStages(program).of;
  const lets = new Map<string, Result.Result<Value, Diagnostic>>();
  const diagnostics: Array<Diagnostic> = [];
  const budget = steps();
  const report = (d: Diagnostic): void => {
    if (!Arr.some(diagnostics, (x) => x.line === d.line && x.column === d.column && x.message === d.message)) {
      diagnostics.push(d);
    }
  };
  const spent = (): boolean => budget.left < 0;
  const run = (e: Expr): Result.Result<Value, Diagnostic> =>
    evaluate({ expr: e, scope: { context, lets, steps: budget } });
  for (const st of letsOf(program)) {
    // A `let` of a later stage is not known yet: a read of it fails rather than taking its name for a symbol
    if ((stages.get(st) ?? 0) > stage) {
      lets.set(st.name, failAt(st.expr.span, `${st.name} is not known yet`));
      continue;
    }
    const r = run(st.expr);
    lets.set(st.name, r);
    // The budget is the exception: spending it fails the resolution, read or not
    if (spent()) {
      if (Result.isFailure(r)) report(r.failure);
      break;
    }
  }
  const value = (e: Expr): Option.Option<Value> => {
    if (spent()) return Option.none();
    const r = run(e);
    if (Result.isSuccess(r)) return Option.some(r.success);
    report(r.failure);
    return Option.none();
  };
  const result = (e: Expr): Result.Result<Value, Diagnostic> => (spent() ? failAt(e.span, BUDGET) : run(e));
  return { diagnostics, value, result };
};
