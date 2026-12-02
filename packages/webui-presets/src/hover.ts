// What a place of a preset is, for the editor's hover: a statement's word, a field, a flag, a builtin, a root, a let,
// or the type of an expression (docs: site/content/developers/presets.mdx).
import { FIELD_ORDER, fieldFlag } from '@llama-webui/shared';
import { Array as Arr, Option, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { type Expr, type Span, STATEMENT_WORDS, type Statement } from './ast.ts';
import type { Compiled } from './checker.ts';
import { IT_DOC, OBJECTIVE_DOCS, ROOT_DOCS, shown, signatureText, STATEMENT_DOCS } from './docs.ts';
import { formatExpr } from './format.ts';
import { linesOf } from './marks.ts';
import { SIGNATURES } from './signatures.ts';
import { FIELD_TARGETS, OBJECTIVE_TARGETS, PIN_TARGETS, type Target } from './targets.ts';
import type { Type } from './types.ts';

export interface HoverInfo {
  /** Offsets in the source (UTF-16, a BOM counted), `to` excluded. */
  readonly from: number;
  readonly to: number;
  /** One line in code style. */
  readonly title: string;
  readonly doc: Option.Option<string>;
  /** A flag of llama-server whose help the app adds (`-ot`, `--jinja`). */
  readonly flag: Option.Option<string>;
  /**
   * The expression whose value the hover shows (`valueAt`): the statement's for its name or field, the call for a
   * builtin, the place itself otherwise; none for a statement word, inside a `where`/`map`/`sort by` body, or when the
   * checker could not type it or its statement's guard.
   */
  readonly expr: Option.Option<Expr>;
  /** The name that value is bound to when it is not the expression's own: a `let`'s, hovered where it is bound. */
  readonly name: Option.Option<string>;
  /**
   * The `when` of the statement hovered by its name or field: `expr` is what the statement sets, only when its guard
   * is true. None inside the statement's expression, whose value is its own whatever the guard.
   */
  readonly when: Option.Option<Expr>;
}

/** A place found on a line: its columns (1-based, `end` excluded) and what it tells. */
interface Found {
  readonly column: number;
  readonly end: number;
  readonly title: string;
  readonly doc: Option.Option<string>;
  readonly flag: Option.Option<string>;
  readonly expr: Option.Option<Expr>;
  readonly name: Option.Option<string>;
  readonly when: Option.Option<Expr>;
}

/** What a statement sets, for the hover of its name or field. */
interface Stated {
  readonly expr: Option.Option<Expr>;
  readonly when: Option.Option<Expr>;
}

const found = (
  column: number,
  length: number,
  title: string,
  more: {
    readonly doc?: string;
    readonly flag?: string;
    readonly expr?: Option.Option<Expr>;
    readonly when?: Option.Option<Expr>;
  } = {},
): Found => ({
  column,
  end: column + length,
  title,
  doc: Option.fromNullishOr(more.doc),
  flag: Option.fromNullishOr(more.flag),
  expr: more.expr ?? Option.none(),
  name: Option.none(),
  when: more.when ?? Option.none(),
});

/** `e` when the checker typed it: an expression with a value to show. */
const valued = (compiled: Compiled, e: Expr | null): Option.Option<Expr> =>
  e !== null && compiled.types.has(e) ? Option.some(e) : Option.none();

/** The expression of a guarded statement with its guard; no value when the checker could not type the guard. */
const stated = (compiled: Compiled, st: { readonly expr: Expr | null; readonly when: Expr | null }): Stated => {
  const when = valued(compiled, st.when);
  return st.when !== null && Option.isNone(when)
    ? { expr: Option.none(), when }
    : { expr: valued(compiled, st.expr), when };
};

const holds = (column: number, from: number, length: number): boolean => column >= from && column < from + length;
const inSpan = (column: number, span: Span): boolean => holds(column, span.column, span.length);

const targetText = (target: Target): string => Arr.join(Arr.map(target, shown), ' or ');
const typed = (name: string, type: Option.Option<Type>): string =>
  Option.match(type, { onNone: () => name, onSome: (t) => `${name}: ${shown(t)}` });

/** The expressions of a statement, in order. */
const exprsOf = (st: Statement): ReadonlyArray<Expr> => {
  switch (st._tag) {
    case 'Preset':
    case 'Description':
      return [];
    case 'Let':
    case 'Objective':
    case 'Score':
      return [st.expr];
    case 'Pin':
    case 'Sweep':
    case 'Env':
      return st.when === null ? [st.expr] : [st.expr, st.when];
    case 'Flag':
      return Arr.filter([st.expr, st.when], (e): e is Expr => e !== null);
  }
};

const children = (e: Expr): ReadonlyArray<Expr> => {
  switch (e._tag) {
    case 'Call':
      return e.args;
    case 'Member':
      return [e.object];
    case 'List':
      return e.items;
    case 'Unary':
      return [e.operand];
    case 'Binary':
      return [e.left, e.right];
    case 'If':
      return [e.cond, e.ifTrue, e.ifFalse];
    case 'Pipe':
      return [e.list, e.body];
    default:
      return [];
  }
};

/** An expression under the column, and whether it is inside a `where`, `map` or `sort by` body (no one value). */
interface Under {
  readonly expr: Expr;
  readonly inBody: boolean;
}

/** The innermost expression whose span holds the column. */
const innermost = (exprs: ReadonlyArray<Expr>, column: number, inBody = false): Option.Option<Under> =>
  Option.flatMap(
    Arr.findFirst(exprs, (e) => inSpan(column, e.span)),
    (e) =>
      Option.orElse(
        e._tag === 'Pipe'
          ? Option.orElse(innermost([e.list], column, inBody), () => innermost([e.body], column, true))
          : innermost(children(e), column, inBody),
        () => Option.some({ expr: e, inBody }),
      ),
  );

/** What an expression tells, the innermost one under the column. */
const exprAt = (
  compiled: Compiled,
  statements: ReadonlyArray<Statement>,
  under: Under,
  column: number,
): Option.Option<Found> =>
  Option.map(described(compiled, statements, under.expr, column), (f) => ({
    ...f,
    // A field of the item and `it` are inside a body
    expr: under.inBody ? Option.none() : valued(compiled, under.expr),
  }));

/** What an expression tells, without its value. */
const described = (
  compiled: Compiled,
  statements: ReadonlyArray<Statement>,
  e: Expr,
  column: number,
): Option.Option<Found> => {
  const type = Option.fromNullishOr(compiled.types.get(e));
  const { span } = e;
  switch (e._tag) {
    case 'Number':
    case 'String':
    case 'Boolean':
      return Option.none();
    case 'Call': {
      if (!holds(column, span.column, e.callee.length))
        return Option.map(type, (t) => found(span.column, span.length, shown(t)));
      return Option.map(Option.fromNullishOr(SIGNATURES[e.callee]), (sig) =>
        found(span.column, e.callee.length, signatureText(sig, e.callee), { doc: sig.doc }),
      );
    }
    case 'Member': {
      const from = span.column + span.length - e.field.length;
      if (!holds(column, from, e.field.length))
        return Option.map(type, (t) => found(span.column, span.length, shown(t)));
      return Option.map(type, (t) => found(from, e.field.length, `${e.field}: ${shown(t)}`));
    }
    case 'It':
      return Option.some(found(span.column, span.length, typed('it', type), { doc: IT_DOC }));
    case 'Name': {
      // What the checker read: a field of the item before a `let` or a root, a `let` (the first of its name, the one
      // it keeps), a root; a word (`f16`) or a name that did not check tells nothing
      switch (compiled.names.get(e)) {
        case 'field':
          return Option.map(type, (t) => found(span.column, span.length, `${e.name}: ${shown(t)}`));
        case 'let':
          return Option.map(
            Arr.findFirst(statements, (st) =>
              st._tag === 'Let' && st.name === e.name ? Option.some(st) : Option.none(),
            ),
            (st) => letFound(compiled, st, span.column, span.length),
          );
        case 'root':
          return Option.some(
            found(span.column, span.length, typed(e.name, type), {
              ...Option.match(Option.fromNullishOr(ROOT_DOCS[e.name]), {
                onNone: () => ({}),
                onSome: (doc) => ({ doc }),
              }),
            }),
          );
        default:
          return Option.none();
      }
    }
    default:
      return Option.map(type, (t) => found(span.column, span.length, shown(t)));
  }
};

const letFound = (
  compiled: Compiled,
  st: Extract<Statement, { readonly _tag: 'Let' }>,
  column: number,
  length: number,
): Found =>
  found(column, length, `let ${typed(st.name, Option.fromNullishOr(compiled.letTypes.get(st.name)))}`, {
    doc: `= ${formatExpr(st.expr)}`,
  });

/** What the statement's own words tell: its first word, a field, a flag's or a variable's name, a let's name. */
const wordsAt = (compiled: Compiled, st: Statement, column: number): Option.Option<Found> => {
  const { span } = st;
  if (st._tag === 'Objective') {
    return holds(column, span.column, st.field.length)
      ? Option.some(
          found(span.column, st.field.length, `${st.field}: ${targetText(OBJECTIVE_TARGETS[st.field])}`, {
            doc: OBJECTIVE_DOCS[st.field],
            expr: valued(compiled, st.expr),
          }),
        )
      : Option.none();
  }
  const word = Arr.findFirst(STATEMENT_WORDS, (w) => w === Str.toLowerCase(st._tag));
  if (Option.isSome(word) && holds(column, span.column, word.value.length)) {
    return Option.some(found(span.column, word.value.length, word.value, { doc: STATEMENT_DOCS[word.value] }));
  }
  switch (st._tag) {
    case 'Pin':
    case 'Sweep': {
      // A pin takes what `PIN_TARGETS` accepts, a sweep a list of one value of the field
      const field = Arr.findFirst(FIELD_ORDER, (k) => k === st.field);
      if (!inSpan(column, st.fieldSpan) || Option.isNone(field)) return Option.none();
      const target = st._tag === 'Pin' ? PIN_TARGETS[field.value] : [FIELD_TARGETS[field.value]];
      return Option.some(
        found(st.fieldSpan.column, st.fieldSpan.length, `${st.field}: ${targetText(target)}`, {
          flag: fieldFlag(field.value),
          ...stated(compiled, st),
        }),
      );
    }
    case 'Flag':
      return inSpan(column, st.nameSpan)
        ? Option.some(
            found(st.nameSpan.column, st.nameSpan.length, `flag "${st.name}"`, {
              flag: st.name,
              ...stated(compiled, st),
            }),
          )
        : Option.none();
    case 'Env':
      return inSpan(column, st.nameSpan)
        ? Option.some(found(st.nameSpan.column, st.nameSpan.length, `env "${st.name}"`, stated(compiled, st)))
        : Option.none();
    case 'Let':
      return inSpan(column, st.nameSpan)
        ? Option.some({
            ...letFound(compiled, st, st.nameSpan.column, st.nameSpan.length),
            expr: valued(compiled, st.expr),
            name: Option.some(st.name),
          })
        : Option.none();
    default:
      return Option.none();
  }
};

/** What the place at `offset` of the compiled source is, if it is something the hover tells. */
export const hoverAt: {
  (offset: number): (compiled: Compiled) => Option.Option<HoverInfo>;
  (compiled: Compiled, offset: number): Option.Option<HoverInfo>;
} = dual(2, (compiled: Compiled, offset: number): Option.Option<HoverInfo> => {
  const line = Arr.findLast(linesOf(compiled.source), (l) => l.start <= offset);
  return Option.flatMap(line, (l) => {
    const column = offset - l.start + 1;
    const { statements } = compiled.program;
    return Option.map(
      Option.flatMap(
        Arr.findFirst(statements, (st) => st.span.line === l.number),
        (st) =>
          Option.orElse(wordsAt(compiled, st, column), () =>
            Option.flatMap(innermost(exprsOf(st), column), (e) => exprAt(compiled, statements, e, column)),
          ),
      ),
      (f) => ({
        from: l.start + f.column - 1,
        to: l.start + f.end - 1,
        title: f.title,
        doc: f.doc,
        flag: f.flag,
        expr: f.expr,
        name: f.name,
        when: f.when,
      }),
    );
  });
});
