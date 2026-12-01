import {
  BENCH_FIELDS,
  BenchParams,
  type Diagnostic,
  type Estimate,
  FIELD_ORDER,
  issuesOf,
  type Objective,
  type PresetSnapshot,
  SweepSpace,
} from '@llama-webui/shared';
import { Array as Arr, Option, Order, Record as Rec, Result, Schema } from 'effect';
import type { Expr, ObjectiveName, Span, Statement } from './ast.ts';
import { argIssue, type Compiled } from './checker.ts';
import type { EstimateView, PresetContext, Stage1Context } from './context.ts';
import { type Evaluator, evaluator } from './eval.ts';
import { CTX_MAX, UB_MAX } from './limits.ts';
import { scoreSource } from './score.ts';
import { isList, isRecord, isSym, type Value } from './values.ts';

/** Every error of a stage that fails, in source order. */
type Failure = ReadonlyArray<Diagnostic>;

/** The errors of a compiled preset, without its warnings. */
const errorsOf = (preset: Compiled): Failure => Arr.filter(preset.diagnostics, (d) => d.severity === 'error');

const at = (span: Span, message: string): Diagnostic => ({ message, severity: 'error', ...span });

const bySpan = Order.combine(
  Order.mapInput(Order.Number, (d: Diagnostic) => d.line),
  Order.mapInput(Order.Number, (d: Diagnostic) => d.column),
);

/** A value with each symbol as its name: what a schema of the shared package decodes. */
const plain = (v: Value): unknown => {
  if (isSym(v)) return v.name;
  if (isList(v)) return Arr.map(v, plain);
  if (isRecord(v)) return Rec.map(v, plain);
  return v;
};

/** A whole number from `min` to `max`, or the message of the field. */
const whole = (field: ObjectiveName, v: Value, min: number, max: number): Result.Result<number, string> => {
  if (typeof v !== 'number' || !Number.isInteger(v)) return Result.fail(`${field}: expected a whole number`);
  if (v < min) return Result.fail(`${field}: at least ${min}`);
  return v > max ? Result.fail(`${field}: at most ${max}`) : Result.succeed(v);
};

/** One of `names`, or the message of the field. */
const oneOf = <const A extends string>(
  field: ObjectiveName,
  v: Value,
  names: ReadonlyArray<A>,
): Result.Result<A, string> =>
  Option.match(
    Arr.findFirst(names, (n) => isSym(v) && v.name === n),
    {
      onNone: () => Result.fail(`${field}: expected ${Arr.join(names, ' or ')}`),
      onSome: Result.succeed,
    },
  );

type Draft = { -readonly [K in keyof Objective]: Objective[K] };

const DEFAULTS: Objective = {
  ctxTarget: 32768,
  ctxMin: 8192,
  kvPreferred: 'q8_0',
  ub: 512,
  placement: 'auto',
  ramOverflow: 'refuse',
};

/** Sets one field of the objective from its value, or gives the message of the field. */
const setField = (draft: Draft, field: ObjectiveName, v: Value): Result.Result<void, string> => {
  switch (field) {
    case 'ctxTarget':
      return isSym(v) && v.name === 'unlimited'
        ? Result.succeed(void (draft.ctxTarget = 'unlimited'))
        : Result.map(whole(field, v, 0, CTX_MAX), (n) => void (draft.ctxTarget = n));
    case 'ctxMin':
      return Result.map(whole(field, v, 256, CTX_MAX), (n) => void (draft.ctxMin = n));
    case 'ub':
      return Result.map(whole(field, v, 1, UB_MAX), (n) => void (draft.ub = n));
    case 'kvPreferred':
      return Result.map(oneOf(field, v, ['f16', 'q8_0']), (n) => void (draft.kvPreferred = n));
    case 'placement':
      return Result.map(oneOf(field, v, ['auto', 'wide']), (n) => void (draft.placement = n));
    case 'ramOverflow':
      return Result.map(oneOf(field, v, ['refuse', 'allow']), (n) => void (draft.ramOverflow = n));
  }
};

const done = <A>(diagnostics: ReadonlyArray<Diagnostic>, a: () => A): Result.Result<A, Failure> =>
  diagnostics.length === 0 ? Result.succeed(a()) : Result.fail(Arr.sort(diagnostics, bySpan));

/** Stage 1: what the preset asks of the estimator. A preset that is not `ok` fails with its own diagnostics. */
export const resolveObjective = (o: {
  readonly preset: Compiled;
  readonly context: Stage1Context;
}): Result.Result<Objective, Failure> => {
  if (!o.preset.ok) return Result.fail(errorsOf(o.preset));
  const { diagnostics, value } = evaluator({ program: o.preset.program, context: o.context, stage: 1 });
  const draft: Draft = { ...DEFAULTS };
  const spans = new Map<ObjectiveName, Span>();
  const invalid = new Set<ObjectiveName>();
  for (const st of o.preset.program.statements) {
    if (st._tag !== 'Objective') continue;
    spans.set(st.field, st.expr.span);
    Option.match(value(st.expr), {
      onNone: () => invalid.add(st.field),
      onSome: (v) =>
        Result.match(setField(draft, st.field, v), {
          onFailure: (message) => {
            invalid.add(st.field);
            diagnostics.push(at(st.expr.span, message));
          },
          onSuccess: () => undefined,
        }),
    });
  }
  const target = draft.ctxTarget;
  if (!invalid.has('ctxTarget') && !invalid.has('ctxMin') && target !== 'unlimited' && draft.ctxMin > target) {
    const span = spans.get('ctxMin') ?? spans.get('ctxTarget') ?? { line: 1, column: 1, length: 0 };
    diagnostics.push(at(span, `ctxMin is above ctxTarget (${target})`));
  }
  return done(diagnostics, () => ({ ...draft }));
};

/** Whether a statement's guard lets it set something: no guard, or one that is true (a guard that fails: no). */
const allowed = (value: Evaluator['value'], when: Expr | null): boolean =>
  when === null || Option.getOrElse(value(when), () => false) === true;

/** The message of the first issue of a schema's failure, or `fallback`. */
const firstIssue = (e: Schema.SchemaError, fallback: string): string =>
  Option.match(Arr.head(issuesOf(e.issue)), { onNone: () => fallback, onSome: (i) => i.message });

/** Stage 1: the parameters the preset pins, each decoded by its field of `BENCH_FIELDS`. */
export const resolvePins = (o: {
  readonly preset: Compiled;
  readonly context: Stage1Context;
}): Result.Result<BenchParams, Failure> => {
  if (!o.preset.ok) return Result.fail(errorsOf(o.preset));
  const { diagnostics, value } = evaluator({ program: o.preset.program, context: o.context, stage: 1 });
  const pins: Record<string, unknown> = {};
  for (const st of o.preset.program.statements) {
    if (st._tag !== 'Pin' || !allowed(value, st.when)) continue;
    const field = Arr.findFirst(FIELD_ORDER, (k) => k === st.field);
    Option.map(
      Option.flatMap(field, (f) => Option.map(value(st.expr), (v) => [f, plain(v)] as const)),
      ([f, v]) =>
        Result.match(Schema.decodeUnknownResult(BENCH_FIELDS[f])(v), {
          onFailure: (e) => diagnostics.push(at(st.expr.span, `${f}: ${firstIssue(e, 'invalid value')}`)),
          onSuccess: (decoded) => void (pins[f] = decoded),
        }),
    );
  }
  if (diagnostics.length > 0) return done(diagnostics, () => ({}));
  return Result.mapError(Schema.decodeResult(BenchParams)(pins), (e) =>
    Arr.map(issuesOf(e.issue), (i) => at({ line: 1, column: 1, length: 0 }, i.message)),
  );
};

/** What a preset adds to the command line and to the environment. */
export interface Emits {
  /** The flags as arguments, in source order. */
  readonly flags: ReadonlyArray<string>;
  /** The same flags, one entry each: its name as written, its value or null for a switch. */
  readonly entries: ReadonlyArray<{ readonly flag: string; readonly value: string | null }>;
  readonly env: Readonly<Record<string, string>>;
}

// oxlint-disable-next-line no-control-regex -- the control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The value of a flag or a variable as an argument: a number written by `String`, a string as is. */
const argument = (
  st: Statement & { readonly name: string },
  v: Value,
  span: Span,
): Result.Result<string, Diagnostic> => {
  if (typeof v !== 'number' && typeof v !== 'string') return Result.fail(at(span, 'expected a number or a string'));
  const text = String(v);
  if (CONTROL.test(text)) return Result.fail(at(span, `${st.name}: a value cannot hold a control character`));
  // A flag's value is an argument of its own: it cannot be a flag the preset could not set by name
  return Option.match(st._tag === 'Flag' ? argIssue(text) : Option.none(), {
    onNone: () => Result.succeed(text),
    onSome: (issue) => Result.fail(at(span, `${st.name}: its value cannot be a flag (${issue})`)),
  });
};

/** Stage 2: the flags as arguments, in source order (`['--jinja', '--numa', 'distribute']`), and the variables. */
export const resolveEmits = (o: {
  readonly preset: Compiled;
  readonly context: PresetContext;
}): Result.Result<Emits, Failure> => {
  if (!o.preset.ok) return Result.fail(errorsOf(o.preset));
  const { diagnostics, value } = evaluator({ program: o.preset.program, context: o.context, stage: 2 });
  const entries: Array<{ readonly flag: string; readonly value: string | null }> = [];
  const env: Record<string, string> = {};
  for (const st of o.preset.program.statements) {
    if ((st._tag !== 'Flag' && st._tag !== 'Env') || !allowed(value, st.when)) continue;
    if (st.expr === null) {
      entries.push({ flag: st.name, value: null });
      continue;
    }
    const span = st.expr.span;
    Option.map(value(st.expr), (v) =>
      Result.match(argument(st, v, span), {
        onFailure: (d) => diagnostics.push(d),
        onSuccess: (text) => {
          if (st._tag === 'Flag') entries.push({ flag: st.name, value: text });
          else env[st.name] = text;
        },
      }),
    );
  }
  const flags = Arr.flatMap(entries, (e) => (e.value === null ? [e.flag] : [e.flag, e.value]));
  return done(diagnostics, () => ({ flags, entries, env }));
};

/** Stage 2: the search space around the estimate. */
export const resolveSpace = (o: {
  readonly preset: Compiled;
  readonly context: PresetContext;
}): Result.Result<SweepSpace, Failure> => {
  if (!o.preset.ok) return Result.fail(errorsOf(o.preset));
  const { diagnostics, value } = evaluator({ program: o.preset.program, context: o.context, stage: 2 });
  const space: Record<string, unknown> = {};
  for (const st of o.preset.program.statements) {
    if (st._tag !== 'Sweep' || !allowed(value, st.when)) continue;
    const field = Arr.findFirst(FIELD_ORDER, (k) => k === st.field);
    Option.map(
      Option.flatMap(field, () => value(st.expr)),
      (v) => {
        const values = plain(v);
        // A sweep whose list is empty adds no dimension
        if (Arr.isArray(values) && values.length === 0) return;
        const one = Schema.decodeResult(SweepSpace)({ [st.field]: values });
        if (Result.isSuccess(one)) space[st.field] = values;
        else {
          const issue = Arr.head(issuesOf(one.failure.issue));
          const message = Option.match(issue, { onNone: () => 'expected a list', onSome: (i) => i.message });
          diagnostics.push(at(st.expr.span, `${st.field}: ${message}`));
        }
      },
    );
  }
  if (diagnostics.length > 0) return done(diagnostics, () => ({}));
  return Result.mapError(Schema.decodeResult(SweepSpace)(space), (e) =>
    Arr.map(issuesOf(e.issue), (i) => at({ line: 1, column: 1, length: 0 }, i.message)),
  );
};

/** What a sweep keeps: the name, the minimum context and the score as it reads the run only (`scoreSource`). */
export const snapshot = (o: {
  readonly id: string;
  readonly preset: Compiled;
  readonly context: Stage1Context;
}): Result.Result<PresetSnapshot, Failure> =>
  Result.flatMap(resolveObjective({ preset: o.preset, context: o.context }), (objective) =>
    Result.match(scoreSource({ program: o.preset.program, context: o.context }), {
      onFailure: (d) => Result.fail([d]),
      onSuccess: (score) => Result.succeed({ id: o.id, name: o.preset.name, ctxMin: objective.ctxMin, score }),
    }),
  );

/** The `estimate` root of the context, from an estimate: 0 (and `dev` `[]`) for a field the flags do not set. */
export const estimateView = (e: Omit<Estimate, 'space' | 'emits'>): EstimateView => ({
  ok: e.ok,
  ctx: e.ctx,
  ncmoe: e.params.ncmoe ?? 0,
  ub: e.params.ub ?? 0,
  t: e.params.t ?? 0,
  b: e.params.b ?? 0,
  ramOverflowBytes: e.ramOverflowBytes,
  kv: e.kv,
  dev: e.params.dev ?? [],
  verdict: e.fit.verdict,
});
