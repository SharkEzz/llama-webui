import type { PresetContext } from '@llama-webui/shared';
import { Array as Arr, Record as Rec, Result, SchemaAST } from 'effect';
import { BOOLEAN, listOf, NUMBER, optional, STRING, symbols, type Type } from './types.ts';

export { DEVICE_ROLES, PresetContext } from '@llama-webui/shared';
export type EstimateView = PresetContext['estimate'];
/** The context before the estimate: what the objective reads. */
export type Stage1Context = Omit<PresetContext, 'estimate'>;

/** The roots of the run, read by the score only: the two last unknown on some runs. */
export const RUN_ROOTS = ['pp', 'tg', 'ctx', 'vramPeakMib', 'draftAcceptPct'] as const;
/** The type of each root of the run. */
export const RUN_TYPES: Readonly<Record<(typeof RUN_ROOTS)[number], Type>> = {
  pp: NUMBER,
  tg: NUMBER,
  ctx: NUMBER,
  vramPeakMib: optional(NUMBER),
  draftAcceptPct: optional(NUMBER),
};

/** The stage of each root: the machine and the model 1, the estimate 2, the run 3 (a literal is 0). */
export const ROOT_STAGES: Readonly<Record<string, Stage>> = {
  devices: 1,
  gpus: 1,
  cpu: 1,
  ram: 1,
  model: 1,
  software: 1,
  estimate: 2,
  pp: 3,
  tg: 3,
  ctx: 3,
  vramPeakMib: 3,
  draftAcceptPct: 3,
};
export type Stage = 0 | 1 | 2 | 3;

/**
 * The type of a value of the schema `ast`: a string, a number, a boolean, a union of string literals (symbols), a
 * type or null (optional), an array (list) or a struct (record). Any other node is a mistake of `PresetContext`, not
 * of a preset: it throws.
 */
export const typeOfSchema = (ast: SchemaAST.AST): Type => {
  if (SchemaAST.isString(ast)) return STRING;
  if (SchemaAST.isNumber(ast)) return NUMBER;
  if (SchemaAST.isBoolean(ast)) return BOOLEAN;
  if (SchemaAST.isUnion(ast)) {
    const known = Arr.filter(ast.types, (t) => !SchemaAST.isNull(t));
    const [only] = known;
    if (known.length < ast.types.length && known.length === 1 && only !== undefined) {
      return optional(typeOfSchema(only));
    }
    const names = Arr.filterMap(ast.types, (t) =>
      SchemaAST.isLiteral(t) && typeof t.literal === 'string' ? Result.succeed(t.literal) : Result.failVoid,
    );
    if (names.length === ast.types.length) return symbols(names);
  }
  if (SchemaAST.isArrays(ast) && ast.elements.length === 0 && ast.rest.length === 1 && ast.rest[0] !== undefined) {
    return listOf(typeOfSchema(ast.rest[0]));
  }
  if (SchemaAST.isObjects(ast)) {
    return {
      _tag: 'Record',
      fields: Rec.fromEntries(Arr.map(ast.propertySignatures, (p) => [String(p.name), typeOfSchema(p.type)])),
    };
  }
  throw new Error(`the preset context has a ${ast._tag} the language has no type for`);
};
