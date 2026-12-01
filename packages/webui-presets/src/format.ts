import { Array as Arr, Option, String as Str } from 'effect';
import { type BinaryOp, type Expr, PIPE_WORDS, type Program, type Statement } from './ast.ts';
import { linesOf, scanLine } from './marks.ts';
import { parse } from './parser.ts';

// Binding strength of each form, loosest first: `if`, the list operations, `??`, `or`, `and`, `not`, comparisons,
// sums, products, unary minus, member access, and the forms that need no parentheses (literals, names, calls, lists,
// `it`).
const IF = 0;
const PIPE = 1;
const COALESCE = 2;
const NOT = 5;
const COMPARE = 6;
const NEG = 9;
const POSTFIX = 10;
const ATOM = 11;

const BINARY: Readonly<Record<BinaryOp, number>> = {
  '??': COALESCE,
  or: 3,
  and: 4,
  '==': COMPARE,
  '!=': COMPARE,
  '<': COMPARE,
  '<=': COMPARE,
  '>': COMPARE,
  '>=': COMPARE,
  '+': 7,
  '-': 7,
  '*': 8,
  '/': 8,
  '%': 8,
};

const strength = (e: Expr): number => {
  switch (e._tag) {
    case 'If':
      return IF;
    case 'Binary':
      return BINARY[e.op];
    case 'Unary':
      return e.op === 'not' ? NOT : NEG;
    case 'Member':
      return POSTFIX;
    case 'Pipe':
      return PIPE;
    default:
      return ATOM;
  }
};

/** A string as a source writes it, in double quotes. */
export const quoted = (text: string): string => `"${Str.replaceAll('"', '\\"')(Str.replaceAll('\\', '\\\\')(text))}"`;

/** `e`, in parentheses when it binds looser than `min`. */
const at = (e: Expr, min: number): string => {
  const text = written(e);
  return strength(e) < min ? `(${text})` : text;
};

const list = (items: ReadonlyArray<Expr>): string => Arr.join(', ')(Arr.map(items, (x) => at(x, IF)));

const written = (e: Expr): string => {
  switch (e._tag) {
    case 'Number':
      return String(e.value);
    case 'String':
      return quoted(e.value);
    case 'Boolean':
      return e.value ? 'true' : 'false';
    case 'Name':
      return e.name;
    case 'Call':
      return `${e.callee}(${list(e.args)})`;
    case 'List':
      return `[${list(e.items)}]`;
    case 'Member':
      return `${at(e.object, POSTFIX)}.${e.field}`;
    case 'Unary': {
      if (e.op === 'not') return `not ${at(e.operand, NOT)}`;
      const operand = at(e.operand, NEG);
      // `- -1` rather than `--1`: the same program, easier to read
      return Str.startsWith('-')(operand) ? `- ${operand}` : `-${operand}`;
    }
    case 'Binary': {
      const s = BINARY[e.op];
      // `??` is right-associative: its left side needs parentheses at the same strength
      if (e.op === '??') return `${at(e.left, s + 1)} ?? ${at(e.right, s)}`;
      // Left-associative: the right side needs parentheses at the same strength; a comparison does not chain.
      const left = at(e.left, s === COMPARE ? s + 1 : s);
      return `${left} ${e.op} ${at(e.right, s + 1)}`;
    }
    case 'If':
      return `if ${at(e.cond, IF)} then ${at(e.ifTrue, IF)} else ${at(e.ifFalse, IF)}`;
    // Left-associative: the body needs parentheses at the same strength (another operation, an `if`)
    case 'Pipe':
      return `${at(e.list, PIPE)} ${PIPE_WORDS[e.op]} ${at(e.body, COALESCE)}`;
    case 'It':
      return 'it';
  }
};

/** An expression with single spaces around its operators and only the parentheses it needs. */
export const formatExpr = (expr: Expr): string => written(expr);

/** ` when EXPR`, or nothing without a guard. */
const guardOf = (when: Expr | null): string => (when === null ? '' : ` when ${formatExpr(when)}`);

const statement = (s: Statement): string => {
  switch (s._tag) {
    case 'Preset':
      return `preset ${quoted(s.name)}`;
    case 'Description':
      return `description ${quoted(s.text)}`;
    case 'Let':
      return `let ${s.name} = ${formatExpr(s.expr)}`;
    case 'Objective':
      return `${s.field} = ${formatExpr(s.expr)}`;
    case 'Sweep':
      return `sweep ${s.field} = ${formatExpr(s.expr)}${guardOf(s.when)}`;
    case 'Pin':
      return `pin ${s.field} = ${formatExpr(s.expr)}${guardOf(s.when)}`;
    case 'Flag':
      return `flag ${quoted(s.name)}${s.expr === null ? '' : ` = ${formatExpr(s.expr)}`}${guardOf(s.when)}`;
    case 'Env':
      return `env ${quoted(s.name)} = ${formatExpr(s.expr)}${guardOf(s.when)}`;
    case 'Score':
      return `score = ${formatExpr(s.expr)}`;
  }
};

/** A program, one statement per line, each line ending with a newline; comments are not kept. */
export const format = (program: Program): string =>
  Arr.join('')(Arr.map(program.statements, (s) => `${statement(s)}\n`));

/** One line of a source as the editor's Format writes it, or `''` for a blank line. */
const formatLine = (raw: string, number: number): string => {
  const text = Str.trimEnd(Str.endsWith('\r')(raw) ? Str.slice(0, -1)(raw) : raw);
  const { stopped, comment } = scanLine({ text, line: number });
  if (Option.isSome(stopped)) return text;
  const cut = Option.getOrElse(comment, () => text.length);
  const code = Str.substring(0, cut)(text);
  const note = Str.substring(cut)(text);
  if (Str.isEmpty(Str.trim(code))) return note;
  const { program, diagnostics } = parse(code);
  if (diagnostics.length > 0 || program.statements.length !== 1) return text;
  const printed = Str.trimEnd(format(program));
  return Str.isEmpty(note) ? printed : `${printed} ${note}`;
};

/**
 * A source as the editor's Format writes it: each statement as `format` prints it, comments kept (a trailing one after
 * one space), a line that does not read kept as written; no trailing spaces, carriage returns or byte order mark, one
 * blank line at most between two others and none at the start or the end, one final newline.
 */
export const formatSource = (source: string): string => {
  const out: Array<string> = [];
  Arr.forEach(linesOf(source), ({ text, number }) => {
    const line = formatLine(text, number);
    if (line !== '' || (out.length > 0 && out.at(-1) !== '')) out.push(line);
  });
  while (out.length > 0 && out.at(-1) === '') out.pop();
  return out.length === 0 ? '' : `${Arr.join('\n')(out)}\n`;
};
