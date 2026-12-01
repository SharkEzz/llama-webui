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
  /** One sentence, shown by the completion and the hover. */
  readonly doc: string;
}

const n: Param = { _tag: 'Type', type: NUMBER };
const numeric = (arity: number, doc: string): Signature => ({
  params: Arr.replicate(n, arity),
  result: NUMBER,
  stage: 0,
  doc,
});

/** The builtins: their parameters, their result and their stage. */
export const SIGNATURES: Readonly<Record<string, Signature>> = {
  count: { params: [{ _tag: 'AnyList' }], result: NUMBER, stage: 0, doc: 'The number of items of the list.' },
  first: {
    params: [{ _tag: 'AnyList' }],
    result: (list) => optional(list._tag === 'List' ? list.of : EMPTY),
    stage: 0,
    doc: 'The first item of the list, unknown when the list is empty.',
  },
  known: {
    params: [{ _tag: 'MaybeUnknown' }],
    result: BOOLEAN,
    stage: 0,
    doc: 'Whether the value is known: a value that may be unknown is read with `??` or tested with it.',
  },
  contains: {
    params: [{ _tag: 'AnyList' }, { _tag: 'ItemOfFirst' }],
    result: BOOLEAN,
    stage: 0,
    doc: 'Whether the list holds the value.',
  },
  min: numeric(2, 'The smaller of the two numbers.'),
  max: numeric(2, 'The larger of the two numbers.'),
  round: numeric(1, 'The nearest whole number.'),
  floor: numeric(1, 'The largest whole number not above it.'),
  ceil: numeric(1, 'The smallest whole number not below it.'),
  clamp: numeric(3, '`x` held between `lo` and `hi`.'),
  sum: {
    params: [{ _tag: 'Type', type: listOf(NUMBER) }],
    result: NUMBER,
    stage: 0,
    doc: 'The sum of the numbers, 0 for `[]`.',
  },
  any: {
    params: [{ _tag: 'Type', type: listOf(BOOLEAN) }],
    result: BOOLEAN,
    stage: 0,
    doc: 'Whether one of the booleans is true, false for `[]`.',
  },
  all: {
    params: [{ _tag: 'Type', type: listOf(BOOLEAN) }],
    result: BOOLEAN,
    stage: 0,
    doc: 'Whether all the booleans are true, true for `[]`.',
  },
  range: {
    params: [n, n],
    result: listOf(NUMBER),
    stage: 0,
    doc: 'The whole numbers from `a` to `b`, at most 1,024 of them.',
  },
  gib: numeric(1, '`n` GiB in bytes.'),
  mib: numeric(1, '`n` MiB in bytes.'),
  around: {
    params: [n, n, n],
    result: listOf(NUMBER),
    stage: 0,
    doc: '`n - spread` to `n + spread` by `step`, without negatives: a sweep around the estimate.',
  },
  deviceSets: {
    params: [{ _tag: 'Type', type: listOf(STRING) }],
    result: listOf(listOf(STRING)),
    stage: 1,
    reads: 'gpus',
    doc: 'The sets of cards worth comparing in a sweep: `dev`, every card, the CUDA ones, the largest alone.',
  },
  kvBytes: {
    params: [n, { _tag: 'Type', type: symbols(CACHE_TYPES) }],
    result: NUMBER,
    stage: 1,
    reads: 'model',
    doc: "The model's KV cache at this context and cache type, in bytes, as the estimator counts it.",
  },
  computeBytes: {
    params: [n],
    result: NUMBER,
    stage: 1,
    reads: 'model',
    doc: "The model's compute buffers at this micro-batch, in bytes, as the estimator counts them.",
  },
  has: {
    params: [{ _tag: 'Type', type: STRING }],
    result: BOOLEAN,
    stage: 1,
    reads: 'software',
    doc: 'Whether the configured llama.cpp lists the flag in its `--help`.',
  },
  versionAtLeast: {
    params: [n],
    result: BOOLEAN,
    stage: 1,
    reads: 'software',
    doc: "Whether llama.cpp's build number is known and at least this one.",
  },
};
