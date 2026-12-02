// The value of one expression of a preset on this machine: what the editor's hover shows under its title.
import { type Diagnostic, fmtBytes } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, Result, String as Str } from 'effect';
import { dual } from 'effect/Function';
import type { Expr, Program } from './ast.ts';
import type { Compiled } from './checker.ts';
import type { EstimateView, Stage, Stage1Context } from './context.ts';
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
  /** Its statement's guard is not true on this machine: the statement sets nothing. */
  | { readonly _tag: 'NotSet' }
  /** It, or its statement's guard, reads the estimate and none is usable. */
  | { readonly _tag: 'NeedsEstimate' };

/** What an evaluation of the server read: its machine, and the estimate when it is of the same source. */
export interface ValueContext {
  readonly machine: Stage1Context;
  readonly estimate: Option.Option<EstimateView>;
}

/** A value shown longer than this is cut, an ellipsis last. */
export const MAX_VALUE_CHARS = 400;

/** What is written of a value so far. */
interface Written {
  text: string;
}

/** Whether enough is written to cut it: nothing more of the value is read. */
const cut = (out: Written): boolean => out.text.length > MAX_VALUE_CHARS;

/**
 * Writes a value until it is past `MAX_VALUE_CHARS`. `let`s share the lists they read, so a few of them make a value
 * of more items than the step budget, or nested deeper than the stack: a bracket is written before what it holds, and
 * no item is read once the text is cut.
 */
const write = (out: Written, v: Value): void => {
  if (v === null) out.text += 'unknown';
  // As a flag sends it (`String`): a digit rounded away would show a value llama-server does not get
  else if (typeof v === 'number') out.text += `${v}`;
  else if (typeof v === 'boolean') out.text += v ? 'true' : 'false';
  else if (typeof v === 'string') out.text += `"${Str.replaceAll('"', '\\"')(Str.replaceAll('\\', '\\\\')(v))}"`;
  else if (isList(v)) {
    out.text += '[';
    for (const [i, item] of v.entries()) {
      if (cut(out)) return;
      if (i > 0) out.text += ', ';
      write(out, item);
    }
    out.text += ']';
  } else if (isSym(v)) out.text += v.name;
  else if (isRecord(v)) {
    const fields = Rec.toEntries(v);
    if (fields.length === 0) {
      out.text += '{}';
      return;
    }
    out.text += '{ ';
    for (const [i, [k, field]] of fields.entries()) {
      if (cut(out)) return;
      out.text += `${i > 0 ? ', ' : ''}${k}: `;
      write(out, field);
    }
    out.text += ' }';
  }
};

/** A value in the language's syntax (strings quoted, lists in brackets, records in braces), cut past `MAX_VALUE_CHARS`. */
export const showValue = (value: Value): string => {
  const out: Written = { text: '' };
  write(out, value);
  return cut(out) ? `${Str.slice(0, MAX_VALUE_CHARS - 1)(out.text)}…` : out.text;
};

/** The name an expression reads its value by: a name, or the field after a dot. */
const nameOf = (e: Expr): Option.Option<string> =>
  e._tag === 'Name' ? Option.some(e.name) : e._tag === 'Member' ? Option.some(e.field) : Option.none();

// The program of each source hovered, its let stages with it (`stageOf`, `evaluator`): never its evaluator, whose
// step budget is each hover's own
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

/** What `valueAt` evaluates: the expression, where, its statement's guard and the name its value is bound to. */
export interface ValueQuery {
  readonly expr: Expr;
  readonly context: ValueContext;
  /** A `let`'s name hovered where it is bound: a size in bytes by its name (`let freeBytes = …`), not the expression's. */
  readonly name?: string | undefined;
  /** The `when` of the statement whose value `expr` is: as a resolution reads it, the value is set only when it is true. */
  readonly when?: Expr | undefined;
}

const later = (a: Stage, b: Stage): Stage => (b > a ? b : a);

/**
 * The value of `expr`, an expression of `compiled` the checker typed, on the machine and the estimate of `context`,
 * with a fresh step budget and the `let`s the checker kept, those of a later stage than what is read left out (a
 * resolution does not pay for them before the estimate either). Under a guard, `when`, the value only when it is true:
 * `NotSet` when it is false or unknown, its failure when it fails. None when it reads the run; `NeedsEstimate` when
 * the expression or the guard reads the estimate and `context` has none.
 */
export const valueAt: {
  (o: ValueQuery): (compiled: Compiled) => Option.Option<ValueAt>;
  (compiled: Compiled, o: ValueQuery): Option.Option<ValueAt>;
} = dual(2, (compiled: Compiled, o: ValueQuery): Option.Option<ValueAt> => {
  const program = keptLets(compiled);
  const stage = later(stageOf(program, o.expr), o.when === undefined ? 0 : stageOf(program, o.when));
  if (stage === 3) return Option.none();
  const estimate = o.context.estimate;
  if (stage === 2 && Option.isNone(estimate)) return Option.some({ _tag: 'NeedsEstimate' });
  const context = Option.match(estimate, {
    onNone: () => o.context.machine,
    onSome: (e) => ({ ...o.context.machine, estimate: e }),
  });
  const { result } = evaluator({ program, context, stage });
  const failed = (d: Diagnostic): ValueAt => ({ _tag: 'Failed', message: d.message });
  const value = (): ValueAt =>
    Result.match(result(o.expr), {
      onFailure: failed,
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
    });
  if (o.when === undefined) return Option.some(value());
  return Option.some(
    Result.match(result(o.when), {
      onFailure: failed,
      onSuccess: (guard): ValueAt => (guard === true ? value() : { _tag: 'NotSet' }),
    }),
  );
});
