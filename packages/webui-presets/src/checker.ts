import { type Diagnostic, ENV_NAME, FIELD_ORDER, serverArgIssue } from '@llama-webui/shared';
import { Array as Arr, Option, Order, Record as Rec, Result, String as Str } from 'effect';
import {
  type Expr,
  type ObjectiveName,
  type Pipe,
  PIPE_WORDS,
  type Program,
  type Span,
  type Statement,
} from './ast.ts';
import { PresetContext, ROOT_STAGES, RUN_ROOTS, RUN_TYPES, type Stage, typeOfSchema } from './context.ts';
import { formatExpr } from './format.ts';
import { parse } from './parser.ts';
import { SIGNATURES } from './signatures.ts';
import { FIELD_TARGETS, OBJECTIVE_TARGETS, PIN_TARGETS, type Target } from './targets.ts';
import {
  accepts,
  BOOLEAN,
  EMPTY,
  either,
  isScalar,
  join,
  bare,
  listOf,
  NUMBER,
  optional,
  show,
  STRING,
  symbols,
  type Type,
} from './types.ts';

/** A root an expression reads, with the place that reads it and the `let` or builtin it goes through. */
export interface Read {
  readonly stage: Stage;
  readonly root: string;
  readonly span: Span;
  readonly via: Option.Option<string>;
}

/**
 * What the checker knows of an expression: its type, the first read of each root it reads, in order, and whether it
 * reads the item of a `where`, `map` or `sort by` around it.
 */
export interface Annotation {
  readonly type: Type;
  readonly reads: ReadonlyArray<Read>;
  readonly item: boolean;
}

export interface Compiled {
  readonly source: string;
  readonly program: Program;
  /** Every diagnostic of the lexer, the parser and the checker, in source order. */
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  /** No diagnostic of severity `error`. */
  readonly ok: boolean;
  readonly name: string;
  readonly description: string;
  /** The roots the preset reads, in the order of the context, then of the run. */
  readonly reads: ReadonlyArray<string>;
  /** What its statements set, each list in source order. */
  readonly emits: {
    readonly pins: ReadonlyArray<string>;
    readonly flags: ReadonlyArray<string>;
    readonly env: ReadonlyArray<string>;
    readonly sweeps: ReadonlyArray<string>;
  };
  /** The objective, a pin, a flag or a variable reads the context. */
  readonly dynamic: boolean;
  /** The type of each expression that checked, by node: what a hover tells. */
  readonly types: ReadonlyMap<Expr, Type>;
  /** The type of each `let` whose expression checked, by name. */
  readonly letTypes: ReadonlyMap<string, Type>;
  /** What each name that checked reads, by node: what a hover tells of it. */
  readonly names: ReadonlyMap<Expr, NameKind>;
}

/** What a bare name reads: a field of the item, a `let`, a root, or a word (`f16`, `gpu`). */
export type NameKind = 'field' | 'let' | 'root' | 'word';

/** Every symbol a type lists, in it or in its fields and items. */
const symbolsOf = (t: Type): ReadonlyArray<string> => {
  switch (t._tag) {
    case 'Symbols':
      return t.names;
    case 'List':
      return symbolsOf(t.of);
    case 'Record':
      return Arr.flatMap(Rec.values(t.fields), symbolsOf);
    default:
      return [];
  }
};

/** A `let` as the checker knows it: where it is, what it is, and whether a statement or a later `let` reads it. */
interface LetEntry {
  readonly line: number;
  readonly nameSpan: Span;
  readonly expr: Expr;
  readonly annotation: Annotation | null;
  read: boolean;
}

/**
 * Where a program is checked: the types of the roots, the symbols anything accepts, the `let`s so far, the item of the
 * innermost `where`, `map` or `sort by` being checked.
 */
interface State {
  readonly roots: Readonly<Record<string, Type>>;
  readonly known: ReadonlySet<string>;
  readonly lets: Map<string, LetEntry>;
  readonly diagnostics: Array<Diagnostic>;
  /** The statement being checked already has its diagnostic: one per statement, like one per line of the parser. */
  failed: boolean;
  item: Option.Option<Type>;
  /** The items of the operations around the innermost one, outermost first: the innermost hides their fields. */
  readonly outer: Array<Type>;
  /** The names a field hid in the statement being checked, warned once per statement. */
  readonly hidden: Set<string>;
  /** The roots the statements read (a `let` counts through what reads it). */
  readonly reads: Set<string>;
  /** Whether the objective, a pin, a flag or a variable reads the context. */
  dynamic: boolean;
  /** The annotation of each expression checked, by node. */
  readonly annotations: Map<Expr, Annotation>;
  /** Each name that reads a `let`: the `let`'s name, by node. */
  readonly letReads: Map<Expr, string>;
  /** What each name that checked reads, by node. */
  readonly names: Map<Expr, NameKind>;
  /** The frozen parts of the score: the largest that read neither the run nor an item, `let`s followed. */
  readonly frozen: Set<Expr>;
}

const report = (s: State, message: string, span: Span): null => {
  if (!s.failed) s.diagnostics.push({ message, severity: 'error', ...span });
  s.failed = true;
  return null;
};

/** A warning: it never stops the preset, and the statement may still have its error. */
const warn = (s: State, message: string, span: Span): void => {
  s.diagnostics.push({ message, severity: 'warning', ...span });
};

/** For each root, the first read of the annotations, in order. */
const mergeReads = (annotations: ReadonlyArray<Annotation>): ReadonlyArray<Read> =>
  Arr.reduce(
    Arr.flatMap(annotations, (a) => a.reads),
    [] as ReadonlyArray<Read>,
    (out, r) => (Arr.some(out, (o) => o.root === r.root) ? out : Arr.append(out, r)),
  );

const annotate = (type: Type, parts: ReadonlyArray<Annotation>): Annotation => ({
  type,
  reads: mergeReads(parts),
  item: Arr.some(parts, (p) => p.item),
});

const mismatch = (expected: Target): string => `expected ${either(Arr.map(expected, show))}`;

const isList = (t: Type): boolean => t._tag === 'List' || t._tag === 'Empty';

/** What is said of a value that may be unknown where a known one is wanted. */
const mayBeUnknown = (e: Expr): string =>
  `${formatExpr(e)} may be unknown: give it a value with ?? or test it with known`;

/** The type of the field `name` of the item being checked, when the item is a record that has it. */
const fieldOfItem = (s: State, field: string): Type | undefined =>
  Option.match(s.item, {
    onNone: () => undefined,
    onSome: (item) => (item._tag === 'Record' ? item.fields[field] : undefined),
  });

/** Whether `e` is a word that names no field of the item, no `let` and no root: a symbol. */
const isSymbol = (s: State, e: Expr): boolean =>
  e._tag === 'Name' && fieldOfItem(s, e.name) === undefined && !s.lets.has(e.name) && !Rec.has(s.roots, e.name);

/** The warning of a field read by its bare name while a `let` (of line `line`) or a root has that name. */
export const shadowing = ({ field, line }: { readonly field: string; readonly line: Option.Option<number> }): string =>
  Option.match(line, {
    onNone: () => `${field} is the item's field here, not the root ${field}`,
    onSome: (n) => `${field} is the item's field here, not the let of line ${n}`,
  });

/**
 * The warning of a field read by its bare name in an operation inside another whose item has that field too: nothing
 * reads the outer item there (`gpus where count(gpus where totalMib > it.totalMib) == 0` compares a card with itself).
 */
export const nesting = (field: string): string =>
  `${field} is the field of the innermost item here: an operation inside another cannot read the outer item`;

/**
 * `e` checked against `expected` (any of its types): the mismatch is reported with `message`, a value that may be
 * unknown where its known type would do with `mayBeUnknown`.
 */
const check = (s: State, e: Expr, expected: Target, message = mismatch(expected)): Annotation | null => {
  const a = synth(s, e, Option.some(expected));
  if (a === null) return null;
  if (Arr.some(expected, (t) => accepts(t, a.type))) return a;
  const unknowable = a.type._tag === 'Optional' && Arr.some(expected, (t) => accepts(t, bare(a.type)));
  return report(s, unknowable ? mayBeUnknown(e) : message, e.span);
};

const infer = (s: State, e: Expr): Annotation | null => synth(s, e, Option.none());

const name = (s: State, e: Expr & { readonly _tag: 'Name' }, expected: Option.Option<Target>): Annotation | null => {
  const local = s.lets.get(e.name);
  // A field of the item, by its bare name, before a `let`, a root or a symbol
  const field = fieldOfItem(s, e.name);
  if (field !== undefined) {
    if ((local !== undefined || Rec.has(s.roots, e.name)) && !s.hidden.has(e.name)) {
      s.hidden.add(e.name);
      // The let is not also "never read": the one warning says why
      if (local !== undefined) local.read = true;
      warn(s, shadowing({ field: e.name, line: Option.map(Option.fromNullishOr(local), (l) => l.line) }), e.span);
    }
    // Once per statement and name, like a hidden `let` (the key cannot be a name)
    const key = `outer ${e.name}`;
    if (!s.hidden.has(key) && Arr.some(s.outer, (t) => t._tag === 'Record' && Rec.has(t.fields, e.name))) {
      s.hidden.add(key);
      warn(s, nesting(e.name), e.span);
    }
    s.names.set(e, 'field');
    return { type: field, reads: [], item: true };
  }
  if (local !== undefined) {
    local.read = true;
    s.letReads.set(e, e.name);
    s.names.set(e, 'let');
    if (local.annotation === null) return null;
    const reads = Arr.map(local.annotation.reads, (r) => ({ ...r, span: e.span, via: Option.some(e.name) }));
    return { type: local.annotation.type, reads, item: false };
  }
  const root = s.roots[e.name];
  if (root !== undefined) {
    const read: Read = { stage: ROOT_STAGES[e.name] ?? 0, root: e.name, span: e.span, via: Option.none() };
    s.names.set(e, 'root');
    return { type: root, reads: [read], item: false };
  }
  const wanted = Option.match(expected, {
    onNone: () => false,
    onSome: (ts) =>
      Arr.some(ts, (t) => {
        const under = bare(t);
        return under._tag === 'Symbols' && Arr.contains(under.names, e.name);
      }),
  });
  if (wanted || s.known.has(e.name)) {
    s.names.set(e, 'word');
    return annotate(symbols([e.name]), []);
  }
  // A field of an outer item only: say why it cannot be read, rather than that it is unknown
  return Arr.some(s.outer, (t) => t._tag === 'Record' && Rec.has(t.fields, e.name))
    ? report(
        s,
        `${e.name} is a field of the outer item: an operation inside another cannot read the outer item`,
        e.span,
      )
    : report(s, `unknown name or value “${e.name}”`, e.span);
};

const call = (s: State, e: Expr & { readonly _tag: 'Call' }): Annotation | null => {
  const sig = SIGNATURES[e.callee];
  if (sig === undefined) return report(s, `unknown function “${e.callee}”`, e.span);
  const arity = sig.params.length;
  if (e.args.length !== arity) return report(s, `${e.callee} takes ${arity} value${arity === 1 ? '' : 's'}`, e.span);
  const args: Array<Annotation> = [];
  for (const [i, param] of Arr.zip(Arr.range(0, arity - 1), sig.params)) {
    const arg = e.args[i];
    if (arg === undefined) return null;
    let a: Annotation | null;
    if (param._tag === 'Type') a = check(s, arg, [param.type], `${e.callee}: expected ${show(param.type)}`);
    else if (param._tag === 'AnyList') {
      a = infer(s, arg);
      if (a?.type._tag === 'Optional' && isList(a.type.of)) a = report(s, mayBeUnknown(arg), arg.span);
      else if (a !== null && !isList(a.type)) a = report(s, `${e.callee}: expected a list`, arg.span);
    } else if (param._tag === 'MaybeUnknown') {
      a = infer(s, arg);
      if (a !== null && a.type._tag !== 'Optional') {
        warn(s, `${e.callee} has no effect: ${formatExpr(arg)} is always known`, e.span);
      }
    } else {
      const first = args[0]?.type;
      a = first?._tag === 'List' ? check(s, arg, [first.of], `${e.callee}: expected ${show(first.of)}`) : infer(s, arg);
    }
    if (a === null) return null;
    args.push(a);
  }
  const result = typeof sig.result === 'function' ? sig.result(args[0]?.type ?? EMPTY) : sig.result;
  const own: ReadonlyArray<Annotation> =
    sig.reads === undefined
      ? []
      : [
          {
            type: result,
            reads: [{ stage: sig.stage, root: sig.reads, span: e.span, via: Option.some(e.callee) }],
            item: false,
          },
        ];
  return annotate(result, [...args, ...own]);
};

const list = (s: State, e: Expr & { readonly _tag: 'List' }, expected: Option.Option<Target>): Annotation | null => {
  const of = Option.flatMap(expected, (ts) =>
    Option.liftPredicate(
      Arr.filterMap(ts, (t) => {
        const under = bare(t);
        return under._tag === 'List' ? Result.succeed(under.of) : Result.failVoid;
      }),
      Arr.isReadonlyArrayNonEmpty,
    ),
  );
  let type: Type = EMPTY;
  const items: Array<Annotation> = [];
  for (const item of e.items) {
    const a = Option.match(of, { onNone: () => infer(s, item), onSome: (t) => check(s, item, t) });
    if (a === null) return null;
    const joined = type._tag === 'Empty' ? Option.some(a.type) : join(type, a.type);
    if (Option.isNone(joined)) {
      return report(s, `the values of a list have one type, not ${show(type)} and ${show(a.type)}`, item.span);
    }
    type = joined.value;
    items.push(a);
  }
  return annotate(e.items.length === 0 ? EMPTY : listOf(type), items);
};

/** `a ?? b`: `b` is checked against the type under `a`'s optional; the result is that type, optional when `b` is. */
const coalesce = (
  s: State,
  e: Expr & { readonly _tag: 'Binary' },
  expected: Option.Option<Target>,
): Annotation | null => {
  const l = synth(s, e.left, Option.map(expected, Arr.map(optional)));
  if (l === null) return null;
  if (l.type._tag !== 'Optional') warn(s, `?? has no effect: ${formatExpr(e.left)} is always known`, e.opSpan);
  const under = bare(l.type);
  const r = synth(s, e.right, Option.some([optional(under)]));
  if (r === null) return null;
  return Option.match(join(under, r.type), {
    onNone: () => report(s, `expected ${show(under)}`, e.right.span),
    onSome: (type) => annotate(type, [l, r]),
  });
};

/**
 * `list where body`, `list map body`, `list sort by body`: the body is checked with the list's item as `it` (an item
 * of no field for `[]`, which each operation keeps `[]`).
 */
const pipe = (s: State, e: Pipe): Annotation | null => {
  const items = infer(s, e.list);
  if (items === null) return null;
  if (items.type._tag === 'Optional' && isList(items.type.of)) return report(s, mayBeUnknown(e.list), e.list.span);
  if (!isList(items.type)) return report(s, `${PIPE_WORDS[e.op]}: expected a list`, e.list.span);
  const outer = s.item;
  if (Option.isSome(outer)) s.outer.push(outer.value);
  s.item = Option.some(items.type._tag === 'List' ? items.type.of : { _tag: 'Record', fields: {} });
  const body =
    e.op === 'where'
      ? check(s, e.body, [BOOLEAN])
      : e.op === 'sortBy'
        ? check(s, e.body, [NUMBER, STRING])
        : infer(s, e.body);
  s.item = outer;
  if (Option.isSome(outer)) s.outer.pop();
  if (body === null) return null;
  const type = items.type._tag === 'Empty' ? EMPTY : e.op === 'map' ? listOf(body.type) : items.type;
  // The body's item is this operation's: the operation reads an item only through its list
  return annotate(type, [items, { ...body, item: false }]);
};

const binary = (
  s: State,
  e: Expr & { readonly _tag: 'Binary' },
  expected: Option.Option<Target>,
): Annotation | null => {
  switch (e.op) {
    case '??':
      return coalesce(s, e, expected);
    case 'and':
    case 'or': {
      const l = check(s, e.left, [BOOLEAN]);
      const r = l === null ? null : check(s, e.right, [BOOLEAN]);
      return l === null || r === null ? null : annotate(BOOLEAN, [l, r]);
    }
    case '==':
    case '!=': {
      // A symbol takes its type from the other side: `estimate.kv == f16` and `f16 == estimate.kv` alike
      const [first, second] = isSymbol(s, e.left) && !isSymbol(s, e.right) ? [e.right, e.left] : [e.left, e.right];
      const a = infer(s, first);
      if (a === null) return null;
      if (a.type._tag === 'Optional' && isScalar(a.type.of)) return report(s, mayBeUnknown(first), first.span);
      if (!isScalar(a.type)) return report(s, `${e.op} compares two numbers, booleans, strings or symbols`, e.opSpan);
      const b = check(s, second, [a.type]);
      return b === null ? null : annotate(BOOLEAN, [a, b]);
    }
    default: {
      const l = check(s, e.left, [NUMBER]);
      const r = l === null ? null : check(s, e.right, [NUMBER]);
      const compares = e.op === '<' || e.op === '<=' || e.op === '>' || e.op === '>=';
      return l === null || r === null ? null : annotate(compares ? BOOLEAN : NUMBER, [l, r]);
    }
  }
};

/** `e`'s annotation, kept by node. */
function synth(s: State, e: Expr, expected: Option.Option<Target>): Annotation | null {
  const a = synthOf(s, e, expected);
  if (a !== null) s.annotations.set(e, a);
  return a;
}

function synthOf(s: State, e: Expr, expected: Option.Option<Target>): Annotation | null {
  switch (e._tag) {
    case 'Number':
      return annotate(NUMBER, []);
    case 'String':
      return annotate(STRING, []);
    case 'Boolean':
      return annotate(BOOLEAN, []);
    case 'Name':
      return name(s, e, expected);
    case 'Call':
      return call(s, e);
    case 'List':
      return list(s, e, expected);
    case 'Member': {
      const object = infer(s, e.object);
      if (object === null) return null;
      // A field read through a record that may be unknown may be unknown
      const record = bare(object.type);
      const field = record._tag === 'Record' ? record.fields[e.field] : undefined;
      if (field === undefined) return report(s, `${formatExpr(e.object)} has no field ${e.field}`, e.span);
      return annotate(object.type._tag === 'Optional' ? optional(field) : field, [object]);
    }
    case 'Unary': {
      const type = e.op === 'not' ? BOOLEAN : NUMBER;
      const operand = check(s, e.operand, [type]);
      return operand === null ? null : annotate(type, [operand]);
    }
    case 'Binary':
      return binary(s, e, expected);
    case 'Pipe':
      return pipe(s, e);
    case 'It':
      return Option.match(s.item, {
        onNone: () => report(s, 'it is the item of where, map and sort by: there is none here', e.span),
        onSome: (item): Annotation => ({ type: item, reads: [], item: true }),
      });
    case 'If': {
      const cond = check(s, e.cond, [BOOLEAN]);
      const branch = (b: Expr) =>
        Option.match(expected, { onNone: () => infer(s, b), onSome: (ts) => check(s, b, ts) });
      const t = cond === null ? null : branch(e.ifTrue);
      const f = t === null ? null : branch(e.ifFalse);
      if (cond === null || t === null || f === null) return null;
      // Two types the statement accepts are enough (`if many then 131072 else unlimited`): the first stands for both
      const type = Option.isSome(expected)
        ? Option.orElseSome(join(t.type, f.type), () => t.type)
        : join(t.type, f.type);
      return Option.match(type, {
        onNone: () => report(s, `the branches of if have one type, not ${show(t.type)} and ${show(f.type)}`, e.span),
        onSome: (joined) => annotate(joined, [cond, t, f]),
      });
    }
  }
}

/** Why an expression reads too late: `it cannot read estimate`, or `n reads gpus` through a `let` or a builtin. */
const reason = (r: Read): string =>
  Option.match(r.via, { onNone: () => `it cannot read ${r.root}`, onSome: (via) => `${via} reads ${r.root}` });

/** The first read of the highest stage among `stages`, if any. */
const highest = (a: Annotation, stages: ReadonlyArray<Stage>): Option.Option<Read> => {
  const within = Arr.filter(a.reads, (r) => Arr.contains(stages, r.stage));
  const top = Arr.reduce(within, 0, (max, r) => Math.max(max, r.stage));
  return Arr.findFirst(within, (r) => r.stage === top);
};

const BEFORE: Readonly<Record<number, string>> = { 2: 'the estimate', 3: 'the run' };

/** What a flag's or a variable's value is. */
const VALUE: Target = [NUMBER, STRING];

const FLAG_NAME = /^--?[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * Why a preset cannot put `arg` on the command line, as a flag or as a flag's value (`--model`, `--model=x`): the
 * context, a flag a profile refuses or a field covers.
 */
export const argIssue = (arg: string): Option.Option<string> => {
  const flag = Arr.headNonEmpty(Str.split(arg, '='));
  if (flag === '-c' || flag === '--ctx-size') return Option.some(`${flag}: the context is set by ctxTarget and ctxMin`);
  return serverArgIssue(arg);
};

/** Why a preset cannot set the flag `name`: its form, or what refuses it on the command line (`argIssue`). */
const flagIssue = (flag: string): Option.Option<string> =>
  FLAG_NAME.test(flag) ? argIssue(flag) : Option.some('a flag is written as on the command line: "--jinja"');

const envIssue = (variable: string): Option.Option<string> =>
  ENV_NAME.test(variable) ? Option.none() : Option.some(`invalid variable name “${variable}”`);

/** `value` with its guard (a boolean) when it has one; null when the guard does not check. */
const guarded = (s: State, value: Annotation, when: Expr | null): Annotation | null => {
  if (when === null) return value;
  const w = check(s, when, [BOOLEAN]);
  return w === null ? null : annotate(value.type, [value, w]);
};

/** Keeps the roots a statement reads; one of the objective, a pin, a flag or a variable that reads the context makes the preset dynamic. */
const record = (s: State, a: Annotation, counts: boolean): void => {
  for (const r of a.reads) s.reads.add(r.root);
  if (counts && Arr.some(a.reads, (r) => r.stage === 1 || r.stage === 2)) s.dynamic = true;
};

/** A value the ranking can keep in a score: a number, a boolean, a string, a symbol or a list of those. */
const keepable = (t: Type): boolean => isScalar(t) || t._tag === 'Empty' || (t._tag === 'List' && isScalar(t.of));

/**
 * Finds the frozen parts of the score, top down, following each `let` that reads the run once (a queue, not a
 * recursion: a chain of them never deepens the stack). A part must be a value the ranking can keep, one that may be
 * unknown on the left of `??` and in `known`; a builtin that reads the context cannot take a value of the run.
 */
const freeze = (s: State, score: Expr): void => {
  const followed = new Set<string>();
  const queue: Array<{ readonly expr: Expr; readonly at: Option.Option<Span> }> = [{ expr: score, at: Option.none() }];
  const visit = (e: Expr, at: Option.Option<Span>, loose: boolean): void => {
    const a = s.annotations.get(e);
    if (a === undefined) return;
    const where = Option.getOrElse(at, () => e.span);
    if (!a.item && !Arr.some(a.reads, (r) => r.stage === 3)) {
      s.frozen.add(e);
      if (!keepable(loose ? bare(a.type) : a.type)) {
        report(
          s,
          `the score cannot keep ${show(a.type)} for the ranking: reduce it to a number first (count, sum, first…)`,
          where,
        );
      }
      return;
    }
    const strict = (x: Expr): void => visit(x, at, false);
    switch (e._tag) {
      case 'Name': {
        const letName = s.letReads.get(e);
        const local = letName === undefined ? undefined : s.lets.get(letName);
        if (letName !== undefined && local !== undefined && !followed.has(letName)) {
          followed.add(letName);
          queue.push({ expr: local.expr, at: Option.some(where) });
        }
        return;
      }
      case 'Call': {
        const sig = SIGNATURES[e.callee];
        if (sig?.reads !== undefined) {
          report(s, `${e.callee} reads ${sig.reads}: in the score it cannot take a value of the run`, where);
          return;
        }
        Arr.forEach(e.args, (x, i) => visit(x, at, sig?.params[i]?._tag === 'MaybeUnknown'));
        return;
      }
      case 'Binary':
        visit(e.left, at, e.op === '??');
        strict(e.right);
        return;
      case 'List':
        Arr.forEach(e.items, strict);
        return;
      case 'Member':
        strict(e.object);
        return;
      case 'Unary':
        strict(e.operand);
        return;
      case 'If':
        Arr.forEach([e.cond, e.ifTrue, e.ifFalse], strict);
        return;
      case 'Pipe':
        strict(e.list);
        strict(e.body);
        return;
      default:
        return;
    }
  };
  for (let i = 0; i < queue.length; i++) {
    const next = queue[i];
    if (next !== undefined) visit(next.expr, next.at, false);
  }
};

/** A statement written once: the line it was first written on, by key. */
type Seen = Map<string, number>;

const once = (s: State, seen: Seen, key: string, what: string, st: Statement): boolean => {
  const line = seen.get(key);
  if (line !== undefined) {
    report(s, `${what} is already set on line ${line}`, st.span);
    return false;
  }
  seen.set(key, st.span.line);
  return true;
};

const statement = (s: State, seen: Seen, st: Statement): void => {
  switch (st._tag) {
    case 'Preset':
      once(s, seen, 'preset', 'preset', st);
      return;
    case 'Description':
      once(s, seen, 'description', 'description', st);
      return;
    case 'Let': {
      const local = s.lets.get(st.name);
      if (local !== undefined) {
        report(s, `${st.name} is already defined on line ${local.line}`, st.nameSpan);
        return;
      }
      if (Rec.has(s.roots, st.name) || Rec.has(SIGNATURES, st.name)) {
        report(s, `${st.name} is already defined`, st.nameSpan);
        return;
      }
      s.lets.set(st.name, {
        line: st.span.line,
        nameSpan: st.nameSpan,
        expr: st.expr,
        annotation: infer(s, st.expr),
        read: false,
      });
      return;
    }
    case 'Objective': {
      if (!once(s, seen, st.field, st.field, st)) return;
      const a = check(s, st.expr, OBJECTIVE_TARGETS[st.field satisfies ObjectiveName]);
      if (a === null) return;
      Option.map(highest(a, [2, 3]), (r) =>
        report(s, `${st.field} is set before ${BEFORE[r.stage]}: ${reason(r)}`, r.span),
      );
      record(s, a, true);
      return;
    }
    case 'Pin': {
      const field = Arr.findFirst(FIELD_ORDER, (k) => k === st.field);
      if (Option.isNone(field)) {
        report(s, `unknown field “${st.field}”`, st.fieldSpan);
        return;
      }
      if (!once(s, seen, `pin ${st.field}`, `pin ${st.field}`, st)) return;
      const value = check(s, st.expr, PIN_TARGETS[field.value]);
      const a = value === null ? null : guarded(s, value, st.when);
      if (a === null) return;
      Option.map(highest(a, [2, 3]), (r) => report(s, `pin is set before ${BEFORE[r.stage]}: ${reason(r)}`, r.span));
      record(s, a, true);
      return;
    }
    case 'Flag':
    case 'Env': {
      const issue = st._tag === 'Flag' ? flagIssue(st.name) : envIssue(st.name);
      if (Option.isSome(issue)) {
        report(s, issue.value, st.nameSpan);
        return;
      }
      const keyword = st._tag === 'Flag' ? 'flag' : 'env';
      if (!once(s, seen, `${keyword} ${st.name}`, `${keyword} ${st.name}`, st)) return;
      const value = st.expr === null ? annotate(STRING, []) : check(s, st.expr, VALUE, 'expected a number or a string');
      const a = value === null ? null : guarded(s, value, st.when);
      if (a === null) return;
      Option.map(highest(a, [3]), (r) => report(s, `${keyword} is set before the run: ${reason(r)}`, r.span));
      record(s, a, true);
      return;
    }
    case 'Sweep': {
      const field = Arr.findFirst(FIELD_ORDER, (k) => k === st.field);
      if (Option.isNone(field)) {
        report(s, `unknown field “${st.field}”`, st.fieldSpan);
        return;
      }
      if (!once(s, seen, `sweep ${st.field}`, `sweep ${st.field}`, st)) return;
      const target = listOf(FIELD_TARGETS[field.value]);
      const a = synth(s, st.expr, Option.some([target]));
      if (a === null) return;
      if (a.type._tag === 'Optional') report(s, mayBeUnknown(st.expr), st.expr.span);
      else if (a.type._tag !== 'List' && a.type._tag !== 'Empty') report(s, 'sweep takes a list', st.expr.span);
      else if (!accepts(target, a.type)) report(s, `expected ${show(target)}`, st.expr.span);
      else {
        const all = guarded(s, a, st.when);
        if (all === null) return;
        Option.map(highest(all, [3]), (r) => report(s, `sweep is set before the run: ${reason(r)}`, r.span));
        // A sweep always reads the estimate: it does not make a preset dynamic
        record(s, all, false);
      }
      return;
    }
    case 'Score': {
      if (!once(s, seen, 'score', 'score', st)) return;
      const a = check(s, st.expr, [NUMBER]);
      if (a === null) return;
      Option.map(highest(a, [2]), (r) => report(s, `the score cannot read the estimate: ${reason(r)}`, r.span));
      record(s, a, false);
      freeze(s, st.expr);
    }
  }
};

const bySpan = Order.combine(
  Order.mapInput(Order.Number, (d: Diagnostic) => d.line),
  Order.mapInput(Order.Number, (d: Diagnostic) => d.column),
);

/** A checker's state with the roots of the context and of the run, or of the run alone. */
const initial = (withContext: boolean): State => {
  const context = typeOfSchema(PresetContext.ast);
  const fields = context._tag === 'Record' ? context.fields : {};
  const known = new Set([
    ...symbolsOf(context),
    ...Arr.flatMap(Rec.values(OBJECTIVE_TARGETS), (ts) => Arr.flatMap(ts, symbolsOf)),
    ...Arr.flatMap(Rec.values(FIELD_TARGETS), symbolsOf),
  ]);
  const roots = withContext ? { ...fields, ...RUN_TYPES } : RUN_TYPES;
  return {
    roots,
    known,
    lets: new Map(),
    diagnostics: [],
    failed: false,
    item: Option.none(),
    outer: [],
    hidden: new Set(),
    reads: new Set(),
    dynamic: false,
    annotations: new Map(),
    letReads: new Map(),
    names: new Map(),
    frozen: new Set(),
  };
};

/** A score on its own (a snapshot's): a number that reads the run only. Its diagnostics, none when it checks. */
export const checkRunExpr = (expr: Expr): ReadonlyArray<Diagnostic> => {
  const s = initial(false);
  const a = check(s, expr, [NUMBER]);
  if (a !== null) {
    Option.map(highest(a, [1, 2]), (r) =>
      report(s, `a snapshot's score reads the run only (${Arr.join(RUN_ROOTS, ', ')}): ${reason(r)}`, r.span),
    );
  }
  return s.diagnostics;
};

/** A preset's source compiled: its program, every diagnostic (syntax, types, stages, names written once), its name and description. */
const checked = (program: Program): State => {
  const s = initial(true);
  const seen: Seen = new Map();
  for (const st of program.statements) {
    s.failed = false;
    s.hidden.clear();
    statement(s, seen, st);
  }
  return s;
};

/** What writing out a checked program's score needs: its frozen parts, and the `let` each name that reads one reads. */
export interface ScoreParts {
  readonly frozen: ReadonlySet<Expr>;
  readonly lets: ReadonlyMap<Expr, Expr>;
}

/** The frozen parts of a program's score and the `let`s its names read, the program checked again. */
export const scoreParts = (program: Program): ScoreParts => {
  const s = checked(program);
  const lets = new Map<Expr, Expr>();
  for (const [node, letName] of s.letReads) {
    const local = s.lets.get(letName);
    if (local !== undefined) lets.set(node, local.expr);
  }
  return { frozen: s.frozen, lets };
};

export const compile = (source: string): Compiled => {
  const { program, diagnostics: syntax } = parse(source);
  const s = checked(program);
  // A `let` that checks and that nothing reads: its error, if it has one, says enough
  for (const [letName, local] of s.lets) {
    if (!local.read && local.annotation !== null) warn(s, `${letName} is never read`, local.nameSpan);
  }
  const preset = Arr.findFirst(program.statements, (st) => st._tag === 'Preset');
  if (Option.isNone(preset)) {
    s.failed = false;
    report(s, 'a preset needs a name: preset "…"', { line: 1, column: 1, length: 0 });
  }
  const description = Arr.findFirst(program.statements, (st) => st._tag === 'Description');
  const diagnostics = Arr.sort([...syntax, ...s.diagnostics], bySpan);
  const named = (tag: 'Pin' | 'Flag' | 'Env' | 'Sweep'): ReadonlyArray<string> =>
    Arr.dedupe(
      Arr.filterMap(program.statements, (st) => {
        if (st._tag !== tag) return Result.failVoid;
        return Result.succeed(st._tag === 'Flag' || st._tag === 'Env' ? st.name : st.field);
      }),
    );
  return {
    source,
    program,
    diagnostics,
    ok: !Arr.some(diagnostics, (d) => d.severity === 'error'),
    name: Option.match(preset, { onNone: () => '', onSome: (p) => p.name }),
    description: Option.match(description, { onNone: () => '', onSome: (d) => d.text }),
    reads: Arr.filter(Rec.keys(s.roots), (root) => s.reads.has(root)),
    emits: { pins: named('Pin'), flags: named('Flag'), env: named('Env'), sweeps: named('Sweep') },
    dynamic: s.dynamic,
    types: new Map(Arr.map([...s.annotations], ([e, a]) => [e, a.type] as const)),
    letTypes: new Map(
      Arr.filterMap([...s.lets], ([letName, local]) =>
        local.annotation === null ? Result.failVoid : Result.succeed([letName, local.annotation.type] as const),
      ),
    ),
    names: s.names,
  };
};
