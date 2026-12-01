import { Array as Arr, String as Str } from 'effect';
import type { BinaryOp, Expr, Program, Statement } from './ast.ts';

// Binding strength of each form, loosest first: `if`, `??`, `or`, `and`, `not`, comparisons, sums, products, unary
// minus, member access, and the forms that need no parentheses (literals, names, calls, lists).
const IF = 0;
const COALESCE = 1;
const NOT = 4;
const COMPARE = 5;
const NEG = 8;
const POSTFIX = 9;
const ATOM = 10;

const BINARY: Readonly<Record<BinaryOp, number>> = {
  '??': COALESCE,
  or: 2,
  and: 3,
  '==': COMPARE,
  '!=': COMPARE,
  '<': COMPARE,
  '<=': COMPARE,
  '>': COMPARE,
  '>=': COMPARE,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
  '%': 7,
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
    default:
      return ATOM;
  }
};

const quoted = (text: string): string => `"${Str.replaceAll('"', '\\"')(Str.replaceAll('\\', '\\\\')(text))}"`;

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
  }
};

/** An expression with single spaces around its operators and only the parentheses it needs. */
export const formatExpr = (expr: Expr): string => written(expr);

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
      return `sweep ${s.field} = ${formatExpr(s.expr)}`;
    case 'Score':
      return `score = ${formatExpr(s.expr)}`;
  }
};

/** A program, one statement per line, each line ending with a newline; comments are not kept. */
export const format = (program: Program): string =>
  Arr.join('')(Arr.map(program.statements, (s) => `${statement(s)}\n`));
