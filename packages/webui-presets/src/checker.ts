import { type Diagnostic, FIELD_ORDER } from '@llama-webui/shared';
import { Array as Arr, Option, Order, Record as Rec, Result } from 'effect';
import type { Expr, ObjectiveName, Program, Span, Statement } from './ast.ts';
import { PresetContext, ROOT_STAGES, type Stage, typeOfSchema } from './context.ts';
import { formatExpr } from './format.ts';
import { parse } from './parser.ts';
import { SIGNATURES } from './signatures.ts';
import { FIELD_TARGETS, OBJECTIVE_TARGETS, type Target } from './targets.ts';
import {
  accepts,
  BOOLEAN,
  EMPTY,
  either,
  isScalar,
  join,
  listOf,
  NUMBER,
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

/** What the checker knows of an expression: its type and, for each stage, the first root it reads of that stage. */
export interface Annotation {
  readonly type: Type;
  readonly reads: ReadonlyArray<Read>;
}

export interface Compiled {
  readonly source: string;
  readonly program: Program;
  /** Every diagnostic of the lexer, the parser and the checker, in source order. */
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  /** No diagnostic. */
  readonly ok: boolean;
  readonly name: string;
  readonly description: string;
}

/** A compiled program with what the checker learnt of it, for the evaluator and the resolution (not exported). */
export interface Checked extends Compiled {
  readonly annotations: ReadonlyMap<Expr, Annotation>;
}

/** The highest stage an expression reads (0 for a literal). */
export const stageOf = (a: Annotation): Stage =>
  Arr.reduce(a.reads, 0 as Stage, (max, r) => (r.stage > max ? r.stage : max));

const RUN: Readonly<Record<string, Type>> = { pp: NUMBER, tg: NUMBER, ctx: NUMBER };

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

/** Where a program is checked: the types of the roots, the symbols anything accepts, the `let`s so far. */
interface State {
  readonly roots: Readonly<Record<string, Type>>;
  readonly known: ReadonlySet<string>;
  readonly lets: Map<string, { readonly line: number; readonly annotation: Annotation | null }>;
  readonly annotations: Map<Expr, Annotation>;
  readonly diagnostics: Array<Diagnostic>;
  /** The statement being checked already has its diagnostic: one per statement, like one per line of the parser. */
  failed: boolean;
}

const report = (s: State, message: string, span: Span): null => {
  if (!s.failed) s.diagnostics.push({ message, ...span });
  s.failed = true;
  return null;
};

/** For each stage, the first read of the annotations, in order. */
const mergeReads = (annotations: ReadonlyArray<Annotation>): ReadonlyArray<Read> =>
  Arr.reduce(
    Arr.flatMap(annotations, (a) => a.reads),
    [] as ReadonlyArray<Read>,
    (out, r) => (Arr.some(out, (o) => o.stage === r.stage) ? out : Arr.append(out, r)),
  );

const annotate = (s: State, e: Expr, type: Type, parts: ReadonlyArray<Annotation>): Annotation => {
  const a: Annotation = { type, reads: mergeReads(parts) };
  s.annotations.set(e, a);
  return a;
};

const mismatch = (expected: Target): string => `expected ${either(Arr.map(expected, show))}`;

/** Whether `e` is a word that names no `let` and no root: a symbol. */
const isSymbol = (s: State, e: Expr): boolean => e._tag === 'Name' && !s.lets.has(e.name) && !Rec.has(s.roots, e.name);

/** `e` checked against `expected` (any of its types): the mismatch is reported with `message`. */
const check = (s: State, e: Expr, expected: Target, message = mismatch(expected)): Annotation | null => {
  const a = synth(s, e, Option.some(expected));
  if (a === null) return null;
  return Arr.some(expected, (t) => accepts(t, a.type)) ? a : report(s, message, e.span);
};

const infer = (s: State, e: Expr): Annotation | null => synth(s, e, Option.none());

const name = (s: State, e: Expr & { readonly _tag: 'Name' }, expected: Option.Option<Target>): Annotation | null => {
  const local = s.lets.get(e.name);
  if (local !== undefined) {
    if (local.annotation === null) return null;
    const reads = Arr.map(local.annotation.reads, (r) => ({ ...r, span: e.span, via: Option.some(e.name) }));
    return annotate(s, e, local.annotation.type, [{ type: local.annotation.type, reads }]);
  }
  const root = s.roots[e.name];
  if (root !== undefined) {
    const read: Read = { stage: ROOT_STAGES[e.name] ?? 0, root: e.name, span: e.span, via: Option.none() };
    return annotate(s, e, root, [{ type: root, reads: [read] }]);
  }
  const wanted = Option.match(expected, {
    onNone: () => false,
    onSome: (ts) => Arr.some(ts, (t) => t._tag === 'Symbols' && Arr.contains(t.names, e.name)),
  });
  return wanted || s.known.has(e.name)
    ? annotate(s, e, symbols([e.name]), [])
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
      if (a !== null && a.type._tag !== 'List' && a.type._tag !== 'Empty') {
        a = report(s, `${e.callee}: expected a list`, arg.span);
      }
    } else {
      const first = args[0]?.type;
      a = first?._tag === 'List' ? check(s, arg, [first.of], `${e.callee}: expected ${show(first.of)}`) : infer(s, arg);
    }
    if (a === null) return null;
    args.push(a);
  }
  const own: ReadonlyArray<Annotation> =
    sig.reads === undefined
      ? []
      : [
          {
            type: sig.result,
            reads: [{ stage: sig.stage, root: sig.reads, span: e.span, via: Option.some(e.callee) }],
          },
        ];
  return annotate(s, e, sig.result, [...args, ...own]);
};

const list = (s: State, e: Expr & { readonly _tag: 'List' }, expected: Option.Option<Target>): Annotation | null => {
  const of = Option.flatMap(expected, (ts) =>
    Option.liftPredicate(
      Arr.filterMap(ts, (t) => (t._tag === 'List' ? Result.succeed(t.of) : Result.failVoid)),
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
  return annotate(s, e, e.items.length === 0 ? EMPTY : listOf(type), items);
};

const binary = (s: State, e: Expr & { readonly _tag: 'Binary' }): Annotation | null => {
  switch (e.op) {
    case 'and':
    case 'or': {
      const l = check(s, e.left, [BOOLEAN]);
      const r = l === null ? null : check(s, e.right, [BOOLEAN]);
      return l === null || r === null ? null : annotate(s, e, BOOLEAN, [l, r]);
    }
    case '==':
    case '!=': {
      // A symbol takes its type from the other side: `estimate.kv == f16` and `f16 == estimate.kv` alike
      const [first, second] = isSymbol(s, e.left) && !isSymbol(s, e.right) ? [e.right, e.left] : [e.left, e.right];
      const a = infer(s, first);
      if (a === null) return null;
      if (!isScalar(a.type)) return report(s, `${e.op} compares two numbers, booleans, strings or symbols`, e.opSpan);
      const b = check(s, second, [a.type]);
      return b === null ? null : annotate(s, e, BOOLEAN, [a, b]);
    }
    default: {
      const l = check(s, e.left, [NUMBER]);
      const r = l === null ? null : check(s, e.right, [NUMBER]);
      const compares = e.op === '<' || e.op === '<=' || e.op === '>' || e.op === '>=';
      return l === null || r === null ? null : annotate(s, e, compares ? BOOLEAN : NUMBER, [l, r]);
    }
  }
};

function synth(s: State, e: Expr, expected: Option.Option<Target>): Annotation | null {
  switch (e._tag) {
    case 'Number':
      return annotate(s, e, NUMBER, []);
    case 'String':
      return annotate(s, e, STRING, []);
    case 'Boolean':
      return annotate(s, e, BOOLEAN, []);
    case 'Name':
      return name(s, e, expected);
    case 'Call':
      return call(s, e);
    case 'List':
      return list(s, e, expected);
    case 'Member': {
      const object = infer(s, e.object);
      if (object === null) return null;
      const field = object.type._tag === 'Record' ? object.type.fields[e.field] : undefined;
      return field === undefined
        ? report(s, `${formatExpr(e.object)} has no field ${e.field}`, e.span)
        : annotate(s, e, field, [object]);
    }
    case 'Unary': {
      const type = e.op === 'not' ? BOOLEAN : NUMBER;
      const operand = check(s, e.operand, [type]);
      return operand === null ? null : annotate(s, e, type, [operand]);
    }
    case 'Binary':
      return binary(s, e);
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
        onSome: (joined) => annotate(s, e, joined, [cond, t, f]),
      });
    }
  }
}

/** Why an expression reads too late: `it cannot read estimate`, or `n reads gpus` through a `let` or a builtin. */
const reason = (r: Read): string =>
  Option.match(r.via, { onNone: () => `it cannot read ${r.root}`, onSome: (via) => `${via} reads ${r.root}` });

/** The read of the highest stage among `stages`, if any. */
const highest = (a: Annotation, stages: ReadonlyArray<Stage>): Option.Option<Read> =>
  Arr.last(
    Arr.sort(
      Arr.filter(a.reads, (r) => Arr.contains(stages, r.stage)),
      Order.mapInput(Order.Number, (r: Read) => r.stage),
    ),
  );

const BEFORE: Readonly<Record<number, string>> = { 2: 'the estimate', 3: 'the run' };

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
      s.lets.set(st.name, { line: st.span.line, annotation: infer(s, st.expr) });
      return;
    }
    case 'Objective': {
      if (!once(s, seen, st.field, st.field, st)) return;
      const a = check(s, st.expr, OBJECTIVE_TARGETS[st.field satisfies ObjectiveName]);
      if (a === null) return;
      Option.map(highest(a, [2, 3]), (r) =>
        report(s, `${st.field} is set before ${BEFORE[r.stage]}: ${reason(r)}`, r.span),
      );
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
      if (a.type._tag !== 'List' && a.type._tag !== 'Empty') report(s, 'sweep takes a list', st.expr.span);
      else if (!accepts(target, a.type)) report(s, `expected ${show(target)}`, st.expr.span);
      else Option.map(highest(a, [3]), (r) => report(s, `sweep is set before the run: ${reason(r)}`, r.span));
      return;
    }
    case 'Score': {
      if (!once(s, seen, 'score', 'score', st)) return;
      const a = check(s, st.expr, [NUMBER]);
      if (a === null) return;
      Option.map(highest(a, [1, 2]), (r) =>
        report(s, `the score reads the run only (pp, tg, ctx): ${reason(r)}`, r.span),
      );
    }
  }
};

const bySpan = Order.combine(
  Order.mapInput(Order.Number, (d: Diagnostic) => d.line),
  Order.mapInput(Order.Number, (d: Diagnostic) => d.column),
);

/** A program checked (types, stages, names written once) internally, with what the checker learnt of it. */
/** A checker's state with the roots of the context and of the run, or of the run alone. */
const initial = (withContext: boolean): State => {
  const context = typeOfSchema(PresetContext.ast);
  const fields = context._tag === 'Record' ? context.fields : {};
  const known = new Set([
    ...symbolsOf(context),
    ...Arr.flatMap(Rec.values(OBJECTIVE_TARGETS), (ts) => Arr.flatMap(ts, symbolsOf)),
    ...Arr.flatMap(Rec.values(FIELD_TARGETS), symbolsOf),
  ]);
  const roots = withContext ? { ...fields, ...RUN } : RUN;
  return { roots, known, lets: new Map(), annotations: new Map(), diagnostics: [], failed: false };
};

/** A score on its own (a snapshot's): a number that reads the run only. Its diagnostics, none when it checks. */
export const checkRunExpr = (expr: Expr): ReadonlyArray<Diagnostic> => {
  const s = initial(false);
  const a = check(s, expr, [NUMBER]);
  if (a !== null) {
    Option.map(highest(a, [1, 2]), (r) =>
      report(s, `the score reads the run only (pp, tg, ctx): ${reason(r)}`, r.span),
    );
  }
  return s.diagnostics;
};

export const compileChecked = (source: string): Checked => {
  const { program, diagnostics: syntax } = parse(source);
  const s = initial(true);
  const seen: Seen = new Map();
  for (const st of program.statements) {
    s.failed = false;
    statement(s, seen, st);
  }
  const preset = Arr.findFirst(program.statements, (st) => st._tag === 'Preset');
  if (Option.isNone(preset)) {
    s.failed = false;
    report(s, 'a preset needs a name: preset "…"', { line: 1, column: 1, length: 0 });
  }
  const description = Arr.findFirst(program.statements, (st) => st._tag === 'Description');
  const diagnostics = Arr.sort([...syntax, ...s.diagnostics], bySpan);
  return {
    source,
    program,
    diagnostics,
    ok: diagnostics.length === 0,
    name: Option.match(preset, { onNone: () => '', onSome: (p) => p.name }),
    description: Option.match(description, { onNone: () => '', onSome: (d) => d.text }),
    annotations: s.annotations,
  };
};

/** A preset's source compiled: its program, every diagnostic, its name and description. */
export const compile = (source: string): Compiled => compileChecked(source);
