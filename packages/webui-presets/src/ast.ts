import { dual } from 'effect/Function';

/** A place in a source: 1-based line and column (in UTF-16 code units, a tab counting as one), and a length. */
export interface Span {
  readonly line: number;
  readonly column: number;
  readonly length: number;
}

/** The span from the start of `from` to the end of `to`, on the line of `from`. */
export const cover: {
  (to: Span): (from: Span) => Span;
  (from: Span, to: Span): Span;
} = dual(2, (from: Span, to: Span): Span => ({
  line: from.line,
  column: from.column,
  length: to.column + to.length - from.column,
}));

/** Words a name cannot take. */
export const KEYWORDS = [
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
  'where',
  'map',
  'sort',
  'by',
  'it',
  'pin',
  'flag',
  'env',
  'when',
] as const;

/** The words that start a statement, the objective's names aside. */
export const STATEMENT_WORDS = ['preset', 'description', 'let', 'pin', 'flag', 'env', 'sweep', 'score'] as const;
export type StatementWord = (typeof STATEMENT_WORDS)[number];

/** What a preset asks of the estimator, each set by its own statement (`ub = 512`). */
export const OBJECTIVES = ['ctxTarget', 'ctxMin', 'kvPreferred', 'ub', 'placement', 'ramOverflow'] as const;
export type ObjectiveName = (typeof OBJECTIVES)[number];

export type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
/** `??` gives its left side unless it is unknown, then its right side. */
export type BinaryOp = '??' | 'or' | 'and' | CompareOp | '+' | '-' | '*' | '/' | '%';
export type UnaryOp = '-' | 'not';

export interface NumberLit {
  readonly _tag: 'Number';
  readonly value: number;
  readonly span: Span;
}
export interface StringLit {
  readonly _tag: 'String';
  readonly value: string;
  readonly span: Span;
}
export interface BooleanLit {
  readonly _tag: 'Boolean';
  readonly value: boolean;
  readonly span: Span;
}
/** A `let`, a root of the context, or a symbol (`f16`, `wide`). */
export interface Name {
  readonly _tag: 'Name';
  readonly name: string;
  readonly span: Span;
}
export interface Call {
  readonly _tag: 'Call';
  readonly callee: string;
  readonly args: ReadonlyArray<Expr>;
  readonly span: Span;
}
export interface Member {
  readonly _tag: 'Member';
  readonly object: Expr;
  readonly field: string;
  readonly span: Span;
}
export interface List {
  readonly _tag: 'List';
  readonly items: ReadonlyArray<Expr>;
  readonly span: Span;
}
export interface Unary {
  readonly _tag: 'Unary';
  readonly op: UnaryOp;
  readonly operand: Expr;
  readonly span: Span;
}
export interface Binary {
  readonly _tag: 'Binary';
  readonly op: BinaryOp;
  readonly left: Expr;
  readonly right: Expr;
  /** The whole expression. */
  readonly span: Span;
  /** The operator alone. */
  readonly opSpan: Span;
}
export interface If {
  readonly _tag: 'If';
  readonly cond: Expr;
  readonly ifTrue: Expr;
  readonly ifFalse: Expr;
  readonly span: Span;
}
/** The operations on a list: keep the items, change them, order them. */
export type PipeOp = 'where' | 'map' | 'sortBy';

/** The words of each operation, as written. */
export const PIPE_WORDS: Readonly<Record<PipeOp, string>> = { where: 'where', map: 'map', sortBy: 'sort by' };

/** `LIST where BODY`, `LIST map BODY`, `LIST sort by BODY`: `BODY` is evaluated once per item, `it`. */
export interface Pipe {
  readonly _tag: 'Pipe';
  readonly op: PipeOp;
  readonly list: Expr;
  readonly body: Expr;
  readonly span: Span;
  /** The operation's word (`sort by`, both words). */
  readonly opSpan: Span;
}
/** The item of the innermost `where`, `map` or `sort by`. */
export interface It {
  readonly _tag: 'It';
  readonly span: Span;
}
export type Expr = NumberLit | StringLit | BooleanLit | Name | Call | Member | List | Unary | Binary | If | Pipe | It;

export interface PresetStatement {
  readonly _tag: 'Preset';
  readonly name: string;
  /** The name's string, its quotes included. */
  readonly nameSpan: Span;
  readonly span: Span;
}
export interface DescriptionStatement {
  readonly _tag: 'Description';
  readonly text: string;
  readonly span: Span;
}
export interface LetStatement {
  readonly _tag: 'Let';
  readonly name: string;
  readonly nameSpan: Span;
  readonly expr: Expr;
  readonly span: Span;
}
export interface ObjectiveStatement {
  readonly _tag: 'Objective';
  readonly field: ObjectiveName;
  readonly expr: Expr;
  readonly span: Span;
}
export interface SweepStatement {
  readonly _tag: 'Sweep';
  readonly field: string;
  readonly fieldSpan: Span;
  readonly expr: Expr;
  /** `when EXPR` at the end of the line: false, the statement sets nothing. */
  readonly when: Expr | null;
  readonly span: Span;
}
/** `pin FIELD = EXPR`: a parameter of the run, set before the estimate. */
export interface PinStatement {
  readonly _tag: 'Pin';
  readonly field: string;
  readonly fieldSpan: Span;
  readonly expr: Expr;
  readonly when: Expr | null;
  readonly span: Span;
}
/** `flag "NAME"` or `flag "NAME" = EXPR`: a flag of llama-server, without or with its value. */
export interface FlagStatement {
  readonly _tag: 'Flag';
  readonly name: string;
  readonly nameSpan: Span;
  readonly expr: Expr | null;
  readonly when: Expr | null;
  readonly span: Span;
}
/** `env "NAME" = EXPR`: a variable of llama-server's environment. */
export interface EnvStatement {
  readonly _tag: 'Env';
  readonly name: string;
  readonly nameSpan: Span;
  readonly expr: Expr;
  readonly when: Expr | null;
  readonly span: Span;
}
export interface ScoreStatement {
  readonly _tag: 'Score';
  readonly expr: Expr;
  readonly span: Span;
}
export type Statement =
  | PresetStatement
  | DescriptionStatement
  | LetStatement
  | ObjectiveStatement
  | SweepStatement
  | PinStatement
  | FlagStatement
  | EnvStatement
  | ScoreStatement;

export interface Program {
  readonly statements: ReadonlyArray<Statement>;
}
