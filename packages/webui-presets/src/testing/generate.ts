// Seeded generators for the properties of the language: random text, and random programs built from the grammar.
import { Array as Arr } from 'effect';
import type { BinaryOp, Expr, PipeOp, Program, Span, Statement } from '../ast.ts';
import { OBJECTIVES } from '../ast.ts';

/** A seeded generator of numbers in [0, 1): the same seed gives the same sequence. */
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

type Random = () => number;

const int = (random: Random, n: number): number => Math.floor(random() * n);
const pick = <A>(random: Random, items: ReadonlyArray<A>): A => {
  const item = items[int(random, items.length)];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
};

const WORDS = [
  'preset',
  'description',
  'let',
  'sweep',
  'score',
  'if',
  'then',
  'else',
  'and',
  'or',
  'not',
  'true',
  'false',
  'ctxTarget',
  'ctxMin',
  'kvPreferred',
  'ub',
  'placement',
  'ramOverflow',
  'ncmoe',
  'dev',
  'ngl',
  'ctk',
  'fa',
  't',
  'gpus',
  'devices',
  'cpu',
  'ram',
  'model',
  'estimate',
  'pp',
  'tg',
  'ctx',
  'f16',
  'q8_0',
  'wide',
  'unlimited',
  'count',
  'contains',
  'min',
  'max',
  'round',
  'clamp',
  'gib',
  'around',
  'deviceSets',
  'first',
  'known',
  'pcieGen',
  'where',
  'map',
  'sort',
  'by',
  'it',
  'sum',
  'any',
  'all',
  'range',
  'kvBytes',
  'computeBytes',
  'has',
  'versionAtLeast',
  'software',
  'pin',
  'flag',
  'env',
  'when',
  'vramPeakMib',
  'draftAcceptPct',
  'n',
  'flags',
  'availableBytes',
];
const SYMBOLS = [
  '=',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '(',
  ')',
  '[',
  ']',
  ',',
  '.',
  '#',
  '??',
  '?',
];
const NUMBERS = ['0', '1', '2.5', '1e6', '1e+21', '1e400', '0.001', '512', '1.', '.5', '007', '1e'];
const STRINGS = ['"a"', '"CUDA0"', '"é \\" \\\\"', '"', '"unterminated', '""'];
const SPACES = [' ', ' ', '  ', '\t', '\n', '\r\n', '\n\n'];

/** Text that mixes the tokens of the language, random characters and line ends. */
export const randomText = (seed: number): string => {
  const random = mulberry32(seed);
  const parts: Array<string> = [];
  const length = int(random, 80);
  for (let i = 0; i < length; i++) {
    const kind = int(random, 10);
    if (kind < 4) parts.push(pick(random, WORDS));
    else if (kind < 6) parts.push(pick(random, SYMBOLS));
    else if (kind < 7) parts.push(pick(random, NUMBERS));
    else if (kind < 8) parts.push(pick(random, STRINGS));
    else if (kind < 9) parts.push(String.fromCharCode(int(random, 0x3000)));
    else parts.push(pick(random, SPACES));
    if (random() < 0.6) parts.push(pick(random, SPACES));
  }
  return Arr.join(parts, '');
};

const SPAN: Span = { line: 1, column: 1, length: 0 };
const NAMES = [
  'n',
  'gpus',
  'tg',
  'ctx',
  'estimate',
  'f16',
  'unlimited',
  'x_1',
  'cpu',
  'wide',
  'totalMib',
  'id',
  'software',
  'vramPeakMib',
  'draftAcceptPct',
];
const FIELDS = ['ncmoe', 'model', 'flags', 'ctx', 'dev', 'x', 'pcieGen', 'p2p'];
const CALLEES = [
  'count',
  'contains',
  'min',
  'clamp',
  'around',
  'deviceSets',
  'first',
  'known',
  'sum',
  'any',
  'all',
  'range',
  'kvBytes',
  'computeBytes',
  'has',
  'versionAtLeast',
  'nope',
];
const PIPES: ReadonlyArray<PipeOp> = ['where', 'map', 'sortBy'];
const OPS: ReadonlyArray<BinaryOp> = ['??', 'or', 'and', '==', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', '%'];
const VALUES = [0, 1, 2.5, 1e21, 0.001, 123_456_789, 1e-7, 1024];
const CHARS = ['a', 'é', ' ', '"', '\\', '#', '=', 'Z', '\t'];

const text = (random: Random): string =>
  Arr.join(
    Arr.makeBy(int(random, 6), () => pick(random, CHARS)),
    '',
  );

const expr = (random: Random, depth: number): Expr => {
  const leaf = depth <= 0 || random() < 0.3;
  const kind = leaf ? int(random, 5) : 5 + int(random, 7);
  switch (kind) {
    case 0:
      return { _tag: 'Number', value: pick(random, VALUES), span: SPAN };
    case 1:
      return { _tag: 'String', value: text(random), span: SPAN };
    case 2:
      return { _tag: 'Boolean', value: random() < 0.5, span: SPAN };
    case 3:
      return { _tag: 'Name', name: pick(random, NAMES), span: SPAN };
    case 4:
      return { _tag: 'It', span: SPAN };
    case 5:
      return {
        _tag: 'Call',
        callee: pick(random, CALLEES),
        args: Arr.makeBy(int(random, 4), () => expr(random, depth - 1)),
        span: SPAN,
      };
    case 6:
      return { _tag: 'List', items: Arr.makeBy(int(random, 4), () => expr(random, depth - 1)), span: SPAN };
    case 7:
      return { _tag: 'Member', object: expr(random, depth - 1), field: pick(random, FIELDS), span: SPAN };
    case 8:
      return { _tag: 'Unary', op: random() < 0.5 ? '-' : 'not', operand: expr(random, depth - 1), span: SPAN };
    case 9:
      return {
        _tag: 'Pipe',
        op: pick(random, PIPES),
        list: expr(random, depth - 1),
        body: expr(random, depth - 1),
        span: SPAN,
        opSpan: SPAN,
      };
    case 10:
      return {
        _tag: 'Binary',
        op: pick(random, OPS),
        left: expr(random, depth - 1),
        right: expr(random, depth - 1),
        span: SPAN,
        opSpan: SPAN,
      };
    default:
      return {
        _tag: 'If',
        cond: expr(random, depth - 1),
        ifTrue: expr(random, depth - 1),
        ifFalse: expr(random, depth - 1),
        span: SPAN,
      };
  }
};

/** A guard half of the time. */
const when = (random: Random): Expr | null => (int(random, 2) === 0 ? null : expr(random, 3));

const statement = (random: Random): Statement => {
  const e = (): Expr => expr(random, 5);
  switch (int(random, 9)) {
    case 0:
      return { _tag: 'Preset', name: text(random), nameSpan: SPAN, span: SPAN };
    case 1:
      return { _tag: 'Description', text: text(random), span: SPAN };
    case 2:
      return { _tag: 'Let', name: pick(random, ['n', 'w', 'x_1']), nameSpan: SPAN, expr: e(), span: SPAN };
    case 3:
      return { _tag: 'Objective', field: pick(random, OBJECTIVES), expr: e(), span: SPAN };
    case 4:
      return {
        _tag: 'Sweep',
        field: pick(random, ['ncmoe', 'dev', 'ub', 'ctk', 'nope']),
        fieldSpan: SPAN,
        expr: e(),
        when: when(random),
        span: SPAN,
      };
    case 5:
      return {
        _tag: 'Pin',
        field: pick(random, ['sm', 't', 'ngl', 'dev', 'nope']),
        fieldSpan: SPAN,
        expr: e(),
        when: when(random),
        span: SPAN,
      };
    case 6:
      return {
        _tag: 'Flag',
        name: pick(random, ['--jinja', '--numa', '-c', 'x', '--port']),
        nameSpan: SPAN,
        expr: int(random, 2) === 0 ? null : e(),
        when: when(random),
        span: SPAN,
      };
    case 7:
      return {
        _tag: 'Env',
        name: pick(random, ['GGML_CUDA_P2P', 'NOTE', '1A']),
        nameSpan: SPAN,
        expr: e(),
        when: when(random),
        span: SPAN,
      };
    default:
      return { _tag: 'Score', expr: e(), span: SPAN };
  }
};

/** A program built from the grammar, of any types: it parses, it need not check. */
export const randomSyntax = (seed: number): Program => {
  const random = mulberry32(seed);
  return { statements: Arr.makeBy(1 + int(random, 8), () => statement(random)) };
};

/** `n` names a source can hold: 1 to 40 characters, quotes and backslashes among them, no line end or control character. */
export const randomNames = (n: number, seed = 7): ReadonlyArray<string> => {
  const random = mulberry32(seed);
  const chars = Arr.filter(CHARS, (c) => c >= ' ');
  return Arr.makeBy(n, () =>
    Arr.join(
      Arr.makeBy(1 + int(random, 40), () => pick(random, chars)),
      '',
    ),
  );
};
