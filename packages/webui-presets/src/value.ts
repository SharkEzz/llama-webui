// The value of one expression of a preset on this machine: what the editor's hover shows under its title.
import { fmtBytes } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, Result, String as Str } from 'effect';
import { dual } from 'effect/Function';
import type { Expr, Program } from './ast.ts';
import type { Compiled } from './checker.ts';
import type { EstimateView, Stage1Context } from './context.ts';
import { evaluator, stageOf } from './eval.ts';
import { isList, isRecord, isSym, type Value } from './values.ts';

/** What a hover shows of an expression's value on this machine. */
export type ValueAt =
  | {
      readonly _tag: 'Value';
      readonly text: string;
      /** `fmtBytes` of a number read by a name that ends in `Bytes`. */
      readonly bytes: Option.Option<string>;
    }
  | { readonly _tag: 'Failed'; readonly message: string }
  /** It reads the estimate and none is usable. */
  | { readonly _tag: 'NeedsEstimate' };

/** What an evaluation of the server read: its machine, and the estimate when it is of the same source. */
export interface ValueContext {
  readonly machine: Stage1Context;
  readonly estimate: Option.Option<EstimateView>;
}

/** A value shown longer than this is cut, an ellipsis last. */
export const MAX_VALUE_CHARS = 400;

const written = (v: Value): string => {
  if (v === null) return 'unknown';
  // As a flag sends it (`String`): a digit rounded away would show a value llama-server does not get
  if (typeof v === 'number') return `${v}`;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return `"${Str.replaceAll('"', '\\"')(Str.replaceAll('\\', '\\\\')(v))}"`;
  if (isList(v)) return `[${Arr.join(Arr.map(v, written), ', ')}]`;
  if (isSym(v)) return v.name;
  if (isRecord(v)) {
    const fields = Arr.map(Rec.toEntries(v), ([k, x]) => `${k}: ${written(x)}`);
    return fields.length === 0 ? '{}' : `{ ${Arr.join(fields, ', ')} }`;
  }
  return '';
};

/** A value in the language's syntax (strings quoted, lists in brackets, records in braces), cut past `MAX_VALUE_CHARS`. */
export const showValue = (value: Value): string => {
  const text = written(value);
  return text.length > MAX_VALUE_CHARS ? `${Str.slice(0, MAX_VALUE_CHARS - 1)(text)}…` : text;
};

/** The name an expression reads its value by: a name, or the field after a dot. */
const nameOf = (e: Expr): Option.Option<string> =>
  e._tag === 'Name' ? Option.some(e.name) : e._tag === 'Member' ? Option.some(e.field) : Option.none();

// The program of each source hovered, its let stages with it (`stageOf`): never its evaluator, whose step budget is
// each hover's own
const kept = new WeakMap<Compiled, Program>();

/** The program with the `let`s the checker kept: those whose expression typed, the first of each name. */
const keptLets = (compiled: Compiled): Program => {
  const known = kept.get(compiled);
  if (known !== undefined) return known;
  const seen = new Set<string>();
  const program = {
    statements: Arr.filter(compiled.program.statements, (st) => {
      if (st._tag !== 'Let') return true;
      if (seen.has(st.name) || !compiled.letTypes.has(st.name)) return false;
      seen.add(st.name);
      return true;
    }),
  };
  kept.set(compiled, program);
  return program;
};

/** What `valueAt` evaluates: the expression, where, and the name its value is bound to when it is not its own. */
export interface ValueQuery {
  readonly expr: Expr;
  readonly context: ValueContext;
  /** A `let`'s name hovered where it is bound: a size in bytes by its name (`let freeBytes = …`), not the expression's. */
  readonly name?: string | undefined;
}

/**
 * The value of `expr`, an expression of `compiled` the checker typed, on the machine and the estimate of `context`,
 * the `let`s the checker kept in scope and a fresh step budget. None when it reads the run; `NeedsEstimate` when it
 * reads the estimate and `context` has none.
 */
export const valueAt: {
  (o: ValueQuery): (compiled: Compiled) => Option.Option<ValueAt>;
  (compiled: Compiled, o: ValueQuery): Option.Option<ValueAt>;
} = dual(2, (compiled: Compiled, o: ValueQuery): Option.Option<ValueAt> => {
  const program = keptLets(compiled);
  const stage = stageOf(program, o.expr);
  if (stage === 3) return Option.none();
  const estimate = o.context.estimate;
  if (stage === 2 && Option.isNone(estimate)) return Option.some({ _tag: 'NeedsEstimate' });
  const context = Option.match(estimate, {
    onNone: () => o.context.machine,
    onSome: (e) => ({ ...o.context.machine, estimate: e }),
  });
  const result = evaluator({ program, context, stage: Option.isSome(estimate) ? 2 : 1 }).result(o.expr);
  return Option.some(
    Result.match(result, {
      onFailure: (d): ValueAt => ({ _tag: 'Failed', message: d.message }),
      onSuccess: (v): ValueAt => ({
        _tag: 'Value',
        text: showValue(v),
        bytes:
          typeof v === 'number'
            ? Option.map(
                Option.filter(
                  Option.orElse(Option.fromUndefinedOr(o.name), () => nameOf(o.expr)),
                  (n) => Str.endsWith('Bytes')(n),
                ),
                () => fmtBytes(v),
              )
            : Option.none(),
      }),
    }),
  );
});
