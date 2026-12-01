import { Array as Arr } from 'effect';
import type { Stage } from './context.ts';
import { listOf, NUMBER, STRING, type Type } from './types.ts';

/** A parameter of a builtin: a type, any list, or a value of the type of the items of the list given first. */
export type Param =
  | { readonly _tag: 'Type'; readonly type: Type }
  | { readonly _tag: 'AnyList' }
  | { readonly _tag: 'ItemOfFirst' };

export interface Signature {
  readonly params: ReadonlyArray<Param>;
  readonly result: Type;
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
  contains: { params: [{ _tag: 'AnyList' }, { _tag: 'ItemOfFirst' }], result: { _tag: 'Boolean' }, stage: 0 },
  min: numeric(2),
  max: numeric(2),
  round: numeric(1),
  floor: numeric(1),
  ceil: numeric(1),
  clamp: numeric(3),
  gib: numeric(1),
  mib: numeric(1),
  around: { params: [n, n, n], result: listOf(NUMBER), stage: 0 },
  deviceSets: {
    params: [{ _tag: 'Type', type: listOf(STRING) }],
    result: listOf(listOf(STRING)),
    stage: 1,
    reads: 'gpus',
  },
};
