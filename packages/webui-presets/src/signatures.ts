import { CACHE_TYPES } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import type { Stage } from './context.ts';
import { BOOLEAN, EMPTY, listOf, NUMBER, optional, STRING, symbols, type Type } from './types.ts';

/**
 * A parameter of a builtin: a type, any list, a value of the type of the items of the list given first, or a value of
 * any type that may be unknown (a warning when it never is).
 */
export type Param =
  | { readonly _tag: 'Type'; readonly type: Type }
  | { readonly _tag: 'AnyList' }
  | { readonly _tag: 'ItemOfFirst' }
  | { readonly _tag: 'MaybeUnknown' };

export interface Signature {
  readonly params: ReadonlyArray<Param>;
  /** The type of a call, or a function of the type of its first value (`first` gives an item of its list). */
  readonly result: Type | ((first: Type) => Type);
  /** The stage of a call, at least: `deviceSets` reads `gpus`. */
  readonly stage: Stage;
  /** The root the builtin reads, named by a stage diagnostic. */
  readonly reads?: string;
}

const n: Param = { _tag: 'Type', type: NUMBER };
const numeric = (arity: number): Signature => ({ params: Arr.replicate(n, arity), result: NUMBER, stage: 0 });

/** The builtins: their parameters, their result and their stage. */
export const SIGNATURES: Readonly<Record<string, Signature>> = {
  count: { params: [{ _tag: 'AnyList' }], result: NUMBER, stage: 0 },
  first: {
    params: [{ _tag: 'AnyList' }],
    result: (list) => optional(list._tag === 'List' ? list.of : EMPTY),
    stage: 0,
  },
  known: { params: [{ _tag: 'MaybeUnknown' }], result: BOOLEAN, stage: 0 },
  contains: { params: [{ _tag: 'AnyList' }, { _tag: 'ItemOfFirst' }], result: BOOLEAN, stage: 0 },
  min: numeric(2),
  max: numeric(2),
  round: numeric(1),
  floor: numeric(1),
  ceil: numeric(1),
  clamp: numeric(3),
  sum: { params: [{ _tag: 'Type', type: listOf(NUMBER) }], result: NUMBER, stage: 0 },
  any: { params: [{ _tag: 'Type', type: listOf(BOOLEAN) }], result: BOOLEAN, stage: 0 },
  all: { params: [{ _tag: 'Type', type: listOf(BOOLEAN) }], result: BOOLEAN, stage: 0 },
  range: { params: [n, n], result: listOf(NUMBER), stage: 0 },
  gib: numeric(1),
  mib: numeric(1),
  around: { params: [n, n, n], result: listOf(NUMBER), stage: 0 },
  deviceSets: {
    params: [{ _tag: 'Type', type: listOf(STRING) }],
    result: listOf(listOf(STRING)),
    stage: 1,
    reads: 'gpus',
  },
  kvBytes: { params: [n, { _tag: 'Type', type: symbols(CACHE_TYPES) }], result: NUMBER, stage: 1, reads: 'model' },
  computeBytes: { params: [n], result: NUMBER, stage: 1, reads: 'model' },
  has: { params: [{ _tag: 'Type', type: STRING }], result: BOOLEAN, stage: 1, reads: 'software' },
  versionAtLeast: { params: [n], result: BOOLEAN, stage: 1, reads: 'software' },
};
