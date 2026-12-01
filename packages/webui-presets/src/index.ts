// The preset language: a preset's source becomes a program, then what it asks of the estimator, the search space
// around the estimate and the score of a run (docs: site/content/developers/presets.mdx).
export type {
  Binary,
  BinaryOp,
  BooleanLit,
  Call,
  DescriptionStatement,
  EnvStatement,
  Expr,
  FlagStatement,
  If,
  It,
  LetStatement,
  List,
  Member,
  Name,
  NumberLit,
  ObjectiveName,
  ObjectiveStatement,
  PinStatement,
  Pipe,
  PipeOp,
  PresetStatement,
  Program,
  ScoreStatement,
  Span,
  Statement,
  StringLit,
  SweepStatement,
  Unary,
  UnaryOp,
} from './ast.ts';
export { KEYWORDS, OBJECTIVES, STATEMENT_WORDS, type StatementWord } from './ast.ts';
export { type BuiltinPreset, builtinPreset, builtinPresets } from './builtinPresets.ts';
export { type Compiled, compile, type NameKind } from './checker.ts';
export { type Completion, complete } from './complete.ts';
export { type HoverInfo, hoverAt } from './hover.ts';
export { OBJECTIVE_DOCS, ROOT_DOCS, STATEMENT_DOCS } from './docs.ts';
export { type EstimateView, PresetContext, type Stage1Context, typeOfSchema } from './context.ts';
export { evaluate, type RunView, type Scope } from './eval.ts';
export { format, formatExpr, formatSource } from './format.ts';
export { LEGACY_SNAPSHOTS } from './legacy.ts';
export { LIMITS } from './limits.ts';
export { type Mark, type MarkKind, marks } from './marks.ts';
export { parse, parseExpr } from './parser.ts';
export {
  type Emits,
  estimateView,
  resolveEmits,
  resolveObjective,
  resolvePins,
  resolveSpace,
  snapshot,
} from './resolve.ts';
export { type ScoreFn, scoreFn } from './score.ts';
export { SIGNATURES, type Signature } from './signatures.ts';
export type { Type } from './types.ts';
export type { Sym, Value } from './values.ts';
export { MAX_VALUE_CHARS, showValue, type ValueAt, type ValueContext, valueAt, type ValueQuery } from './value.ts';
export { ALLOWED_ENV, ALLOWED_FLAGS, refusedNames, refusedValues, type Rule } from './allowlist.ts';
export { renamed } from './rename.ts';
