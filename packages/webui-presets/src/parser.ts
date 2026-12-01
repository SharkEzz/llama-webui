import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result, String as Str } from 'effect';
import {
  type BinaryOp,
  type CompareOp,
  cover,
  type Expr,
  KEYWORDS,
  type PipeOp,
  OBJECTIVES,
  type Program,
  type Span,
  type Statement,
} from './ast.ts';
import { lexLine, type Token } from './lexer.ts';
import { LIMITS } from './limits.ts';

/** Where a line is read: its tokens, the next one, the nesting so far and the first problem met. */
interface State {
  readonly tokens: ReadonlyArray<Token>;
  /** Just after the last token: where "the end of the line" is. */
  readonly end: Span;
  pos: number;
  depth: number;
  failure: Diagnostic | undefined;
}

const COMPARE: ReadonlyArray<CompareOp> = ['==', '!=', '<', '<=', '>', '>='];

const peek = (s: State): Token | undefined => s.tokens[s.pos];
const isOp = (t: Token | undefined, ops: ReadonlyArray<string>): boolean =>
  t?._tag === 'Op' && Arr.contains(ops, t.text);
const isWord = (t: Token | undefined, word: string): boolean => t?._tag === 'Word' && t.text === word;
/** The operator of `ops` the next token is (a string's text keeps its quotes: it is never one). */
const opAt = <O extends string>(s: State, ops: ReadonlyArray<O>): Option.Option<O> => {
  const t = peek(s);
  return t === undefined ? Option.none() : Arr.findFirst(ops, (o) => o === t.text);
};
const shown = (t: Token | undefined): string => (t === undefined ? 'the end of the line' : `“${t.text}”`);

/** Records the line's first problem (at the next token, or at the end of the line) and gives nothing. */
const fail = (s: State, message: string, span?: Span): null => {
  s.failure ??= { message, severity: 'error', ...(span ?? peek(s)?.span ?? s.end) };
  return null;
};

const expectOp = (s: State, op: string, context: string): Token | null => {
  const t = peek(s);
  if (t === undefined || !isOp(t, [op])) return fail(s, `expected “${op}” ${context}, not ${shown(t)}`);
  s.pos += 1;
  return t;
};

/** One more level of nesting, if `LIMITS.depth` allows it (else the line stops). */
const deeper = (s: State): boolean => {
  if (s.depth >= LIMITS.depth) {
    fail(s, `nested too deeply: at most ${LIMITS.depth} levels`);
    return false;
  }
  s.depth += 1;
  return true;
};

/** One more level of nesting around `f`: beyond `LIMITS.depth`, the line stops. */
const nested = <A>(s: State, f: () => A | null): A | null => {
  if (!deeper(s)) return null;
  const a = f();
  s.depth -= 1;
  return a;
};

const binary = (op: BinaryOp, left: Expr, right: Expr, opSpan: Span): Expr => ({
  _tag: 'Binary',
  op,
  left,
  right,
  span: cover(left.span, right.span),
  opSpan,
});

/**
 * `left (op right)*`, each side read by `side`. Each operator of the chain is one more level of the tree: it counts
 * towards `LIMITS.depth` like a parenthesis, so that a long chain cannot overflow the stack of what walks the tree.
 */
const leftAssoc = (s: State, ops: ReadonlyArray<BinaryOp>, side: (s: State) => Expr | null): Expr | null => {
  const depth = s.depth;
  let left = side(s);
  let more = true;
  while (left !== null && more) {
    const t = peek(s);
    const op = opAt(s, ops);
    more = t !== undefined && Option.isSome(op);
    if (t !== undefined && Option.isSome(op)) {
      if (deeper(s)) {
        s.pos += 1;
        const right = side(s);
        left = right === null ? null : binary(op.value, left, right, t.span);
      } else left = null;
    }
  }
  s.depth = depth;
  return left;
};

/** The items of a list or the arguments of a call, up to (not including) `close`. */
const items = (s: State, close: string): ReadonlyArray<Expr> | null => {
  const out: Array<Expr> = [];
  let more = !isOp(peek(s), [close]);
  while (more) {
    if (out.length === LIMITS.listLength) return fail(s, `a list holds at most ${LIMITS.listLength} values`);
    const e = expr(s);
    if (e === null) return null;
    out.push(e);
    more = isOp(peek(s), [',']);
    if (more) s.pos += 1;
  }
  return out;
};

const primary = (s: State): Expr | null => {
  const t = peek(s);
  if (t === undefined) return fail(s, 'expected a value, not the end of the line');
  if (t._tag === 'Number') {
    s.pos += 1;
    return { _tag: 'Number', value: t.value, span: t.span };
  }
  if (t._tag === 'String') {
    s.pos += 1;
    return { _tag: 'String', value: t.value, span: t.span };
  }
  if (t._tag === 'Word') {
    if (t.text === 'true' || t.text === 'false') {
      s.pos += 1;
      return { _tag: 'Boolean', value: t.text === 'true', span: t.span };
    }
    if (t.text === 'it') {
      s.pos += 1;
      return { _tag: 'It', span: t.span };
    }
    if (Arr.contains(KEYWORDS, t.text)) return fail(s, `expected a value, not the keyword “${t.text}”`);
    s.pos += 1;
    if (!isOp(peek(s), ['('])) return { _tag: 'Name', name: t.text, span: t.span };
    s.pos += 1;
    const args = nested(s, () => items(s, ')'));
    if (args === null) return null;
    const close = expectOp(s, ')', `to close the call of ${t.text}`);
    if (close === null) return null;
    return { _tag: 'Call', callee: t.text, args, span: cover(t.span, close.span) };
  }
  if (isOp(t, ['('])) {
    s.pos += 1;
    const inner = nested(s, () => expr(s));
    if (inner === null) return null;
    return expectOp(s, ')', 'to close “(”') === null ? null : inner;
  }
  if (isOp(t, ['['])) {
    s.pos += 1;
    const list = nested(s, () => items(s, ']'));
    if (list === null) return null;
    const close = expectOp(s, ']', 'to close the list');
    if (close === null) return null;
    return { _tag: 'List', items: list, span: cover(t.span, close.span) };
  }
  return fail(s, `expected a value, not ${shown(t)}`);
};

const postfix = (s: State): Expr | null => {
  const depth = s.depth;
  let e = primary(s);
  while (e !== null && isOp(peek(s), ['.'])) {
    s.pos += 1;
    const field = peek(s);
    if (field?._tag !== 'Word') e = fail(s, `expected a field name after “.”, not ${shown(field)}`);
    else if (deeper(s)) {
      s.pos += 1;
      e = { _tag: 'Member', object: e, field: field.text, span: cover(e.span, field.span) };
    } else e = null;
  }
  s.depth = depth;
  return e;
};

const unary = (s: State): Expr | null => {
  const t = peek(s);
  if (t === undefined || !isOp(t, ['-'])) return postfix(s);
  s.pos += 1;
  const operand = nested(s, () => unary(s));
  return operand === null ? null : { _tag: 'Unary', op: '-', operand, span: cover(t.span, operand.span) };
};

const product = (s: State) => leftAssoc(s, ['*', '/', '%'], unary);
const sum = (s: State) => leftAssoc(s, ['+', '-'], product);

const compare = (s: State): Expr | null => {
  const left = sum(s);
  const t = peek(s);
  const op = opAt(s, COMPARE);
  if (left === null || t === undefined || Option.isNone(op)) return left;
  s.pos += 1;
  const right = sum(s);
  if (right === null) return null;
  const next = peek(s);
  if (isOp(next, COMPARE)) return fail(s, `comparisons do not chain: join them with and (a < b and b < c)`);
  return binary(op.value, left, right, t.span);
};

const not = (s: State): Expr | null => {
  const t = peek(s);
  if (t === undefined || !isWord(t, 'not')) return compare(s);
  s.pos += 1;
  const operand = nested(s, () => not(s));
  return operand === null ? null : { _tag: 'Unary', op: 'not', operand, span: cover(t.span, operand.span) };
};

const and = (s: State) => leftAssoc(s, ['and'], not);
const or = (s: State) => leftAssoc(s, ['or'], and);

/** `a ?? b ?? c`, right associative: `a ?? (b ?? c)`. Each `??` is one more level of nesting. */
const coalesce = (s: State): Expr | null => {
  const left = or(s);
  const t = peek(s);
  if (left === null || t === undefined || !isOp(t, ['??'])) return left;
  s.pos += 1;
  const right = nested(s, () => coalesce(s));
  return right === null ? null : binary('??', left, right, t.span);
};

/** The operation the next words name, `sort by` taking both, with its span; none when they name none. */
const pipeOp = (s: State): Option.Option<{ readonly op: PipeOp; readonly span: Span } | null> => {
  const t = peek(s);
  if (t?._tag !== 'Word') return Option.none();
  if (t.text === 'where' || t.text === 'map') {
    s.pos += 1;
    return Option.some({ op: t.text, span: t.span });
  }
  if (t.text !== 'sort') return Option.none();
  s.pos += 1;
  const by = peek(s);
  if (!isWord(by, 'by')) return Option.some(fail(s, `expected “by” after sort, not ${shown(by)}`));
  s.pos += 1;
  return Option.some({ op: 'sortBy', span: cover(t.span, by?.span ?? t.span) });
};

/**
 * `list (where|map|sort by) body …`, left associative; each body is a `??`-level expression (an `if` or another
 * operation there takes parentheses). Each operation is one more level of nesting.
 */
const pipe = (s: State): Expr | null => {
  const depth = s.depth;
  let list = coalesce(s);
  let next = list === null ? Option.none() : pipeOp(s);
  while (list !== null && Option.isSome(next)) {
    const at = next.value;
    if (at === null || !deeper(s)) list = null;
    else {
      const body = coalesce(s);
      list =
        body === null
          ? null
          : { _tag: 'Pipe', op: at.op, list, body, span: cover(list.span, body.span), opSpan: at.span };
    }
    next = list === null ? Option.none() : pipeOp(s);
  }
  s.depth = depth;
  return list;
};

function expr(s: State): Expr | null {
  const t = peek(s);
  if (t === undefined || !isWord(t, 'if')) return pipe(s);
  s.pos += 1;
  return nested(s, () => {
    const cond = expr(s);
    if (cond === null) return null;
    if (!isWord(peek(s), 'then')) return fail(s, `expected “then” after the condition of if, not ${shown(peek(s))}`);
    s.pos += 1;
    const ifTrue = expr(s);
    if (ifTrue === null) return null;
    if (!isWord(peek(s), 'else')) return fail(s, `expected “else” after the value of then, not ${shown(peek(s))}`);
    s.pos += 1;
    const ifFalse = expr(s);
    if (ifFalse === null) return null;
    return { _tag: 'If', cond, ifTrue, ifFalse, span: cover(t.span, ifFalse.span) };
  });
}

/** An expression that ends the line. */
const lastExpr = (s: State): Expr | null => {
  const e = expr(s);
  if (e === null) return null;
  const t = peek(s);
  return t === undefined ? e : fail(s, `expected the end of the line, not ${shown(t)}`);
};

/** What ends a line that may take a guard: nothing, or `when EXPR` (none when the line does not read). */
const guard = (s: State): Option.Option<Expr | null> => {
  const t = peek(s);
  if (t === undefined) return Option.some(null);
  if (!isWord(t, 'when')) {
    fail(s, `expected the end of the line, not ${shown(t)}`);
    return Option.none();
  }
  s.pos += 1;
  const e = lastExpr(s);
  return e === null ? Option.none() : Option.some(e);
};

/** An expression, then its guard if any. */
const guarded = (s: State): { readonly expr: Expr; readonly when: Expr | null } | null => {
  const e = expr(s);
  if (e === null) return null;
  return Option.match(guard(s), { onNone: () => null, onSome: (when) => ({ expr: e, when }) });
};

/** `= expr`, then its guard if any. */
const assignedGuarded = (s: State, target: string) =>
  expectOp(s, '=', `after ${target}`) === null ? null : guarded(s);

/** A string in double quotes after `keyword`, with its span. */
const quotedName = (s: State, keyword: string): { readonly name: string; readonly span: Span } | null => {
  const t = peek(s);
  if (t?._tag !== 'String') return fail(s, `expected a string in double quotes after ${keyword}`);
  s.pos += 1;
  return { name: t.value, span: t.span };
};

/** A string that ends the line, after `keyword`, with its span. */
const lastString = (s: State, keyword: string): { readonly text: string; readonly span: Span } | null => {
  const t = peek(s);
  if (t?._tag !== 'String') return fail(s, `expected a string in double quotes after ${keyword}`);
  s.pos += 1;
  const next = peek(s);
  return next === undefined
    ? { text: t.value, span: t.span }
    : fail(s, `expected the end of the line, not ${shown(next)}`);
};

/** `= expr` to the end of the line. */
const assigned = (s: State, target: string): Expr | null =>
  expectOp(s, '=', `after ${target}`) === null ? null : lastExpr(s);

const statement = (s: State): Statement | null => {
  const first = s.tokens[0];
  const last = Arr.last(s.tokens);
  if (first === undefined || Option.isNone(last)) return null;
  const span = cover(first.span, last.value.span);
  s.pos = 1;
  if (first._tag !== 'Word') return fail(s, `expected a statement, not ${shown(first)}`, first.span);
  switch (first.text) {
    case 'preset': {
      const name = lastString(s, 'preset');
      return name === null ? null : { _tag: 'Preset', name: name.text, nameSpan: name.span, span };
    }
    case 'description': {
      const text = lastString(s, 'description');
      return text === null ? null : { _tag: 'Description', text: text.text, span };
    }
    case 'let': {
      const name = peek(s);
      if (name?._tag !== 'Word') return fail(s, `expected a name after let, not ${shown(name)}`);
      if (Arr.contains(KEYWORDS, name.text)) return fail(s, `a let cannot take the name of the keyword “${name.text}”`);
      s.pos += 1;
      const e = assigned(s, name.text);
      return e === null ? null : { _tag: 'Let', name: name.text, nameSpan: name.span, expr: e, span };
    }
    case 'sweep': {
      const field = peek(s);
      if (field?._tag !== 'Word') return fail(s, `expected the field to sweep after sweep, not ${shown(field)}`);
      s.pos += 1;
      const g = assignedGuarded(s, `sweep ${field.text}`);
      return g === null ? null : { _tag: 'Sweep', field: field.text, fieldSpan: field.span, ...g, span };
    }
    case 'pin': {
      const field = peek(s);
      if (field?._tag !== 'Word') return fail(s, `expected the field to pin after pin, not ${shown(field)}`);
      s.pos += 1;
      const g = assignedGuarded(s, `pin ${field.text}`);
      return g === null ? null : { _tag: 'Pin', field: field.text, fieldSpan: field.span, ...g, span };
    }
    case 'flag': {
      const name = quotedName(s, 'flag');
      if (name === null) return null;
      if (isOp(peek(s), ['='])) {
        s.pos += 1;
        const g = guarded(s);
        return g === null ? null : { _tag: 'Flag', name: name.name, nameSpan: name.span, ...g, span };
      }
      return Option.match(guard(s), {
        onNone: () => null,
        onSome: (when): Statement => ({ _tag: 'Flag', name: name.name, nameSpan: name.span, expr: null, when, span }),
      });
    }
    case 'env': {
      const name = quotedName(s, 'env');
      if (name === null) return null;
      const g = assignedGuarded(s, `env ${name.name}`);
      return g === null ? null : { _tag: 'Env', name: name.name, nameSpan: name.span, ...g, span };
    }
    case 'score': {
      const e = assigned(s, 'score');
      return e === null ? null : { _tag: 'Score', expr: e, span };
    }
    default: {
      const field = Arr.findFirst(OBJECTIVES, (o) => o === first.text);
      if (Option.isNone(field)) return fail(s, `expected a statement, not ${shown(first)}`, first.span);
      const e = assigned(s, first.text);
      return e === null ? null : { _tag: 'Objective', field: field.value, expr: e, span };
    }
  }
};

const state = (tokens: ReadonlyArray<Token>, line: number): State => {
  const end = Option.match(Arr.last(tokens), {
    onNone: () => ({ line, column: 1, length: 0 }),
    onSome: (t) => ({ line, column: t.span.column + t.span.length, length: 0 }),
  });
  return { tokens, end, pos: 0, depth: 0, failure: undefined };
};

/** The source without its byte order mark, or one diagnostic when it is beyond `LIMITS.sourceChars`. */
const prepared = (source: string): Result.Result<string, Diagnostic> => {
  const text = Str.startsWith('\uFEFF')(source) ? Str.slice(1)(source) : source;
  return text.length > LIMITS.sourceChars
    ? Result.fail({
        message: `the source is longer than ${LIMITS.sourceChars} characters`,
        severity: 'error',
        line: 1,
        column: 1,
        length: 0,
      })
    : Result.succeed(text);
};

/**
 * A program from its source, one statement per line: a line that does not read is one diagnostic and no statement,
 * and the next lines are still read. `\r\n`, tabs, a byte order mark and a missing final newline are accepted.
 */
export const parse = (
  source: string,
): { readonly program: Program; readonly diagnostics: ReadonlyArray<Diagnostic> } => {
  const text = prepared(source);
  if (Result.isFailure(text)) return { program: { statements: [] }, diagnostics: [text.failure] };
  const statements: Array<Statement> = [];
  const diagnostics: Array<Diagnostic> = [];
  Arr.forEach(Str.split('\n')(text.success), (line, i) => {
    const tokens = lexLine({ text: line, line: i + 1 });
    if (Result.isFailure(tokens)) {
      diagnostics.push(tokens.failure);
      return;
    }
    const s = state(tokens.success, i + 1);
    const st = statement(s);
    if (st !== null) statements.push(st);
    else if (s.failure !== undefined) diagnostics.push(s.failure);
  });
  return { program: { statements }, diagnostics };
};

/** One expression on one line (no statement around it). */
export const parseExpr = (
  source: string,
): { readonly expr: Option.Option<Expr>; readonly diagnostics: ReadonlyArray<Diagnostic> } => {
  const text = prepared(source);
  if (Result.isFailure(text)) return { expr: Option.none(), diagnostics: [text.failure] };
  const tokens = lexLine({ text: text.success, line: 1 });
  if (Result.isFailure(tokens)) return { expr: Option.none(), diagnostics: [tokens.failure] };
  const s = state(tokens.success, 1);
  const e = lastExpr(s);
  return e === null
    ? { expr: Option.none(), diagnostics: s.failure === undefined ? [] : [s.failure] }
    : { expr: Option.some(e), diagnostics: [] };
};
