import { Array as Arr, Predicate } from 'effect';
import { dual } from 'effect/Function';

/** A symbol: a word that names a value of its own (`f16`, `wide`, `unlimited`). */
export interface Sym {
  readonly _tag: 'Symbol';
  readonly name: string;
}

/**
 * A value of the language. A field of the context that the checker types as symbols holds its name as a string; `null`
 * is the unknown value (a card's link the monitor does not read, the first item of an empty list).
 */
export type Value = number | boolean | string | null | Sym | ReadonlyArray<Value> | { readonly [field: string]: Value };

export const sym = (name: string): Sym => ({ _tag: 'Symbol', name });

export const isList = (v: Value | undefined): v is ReadonlyArray<Value> => Arr.isArray(v);

export const isSym = (v: Value): v is Sym => Predicate.isObject(v) && !isList(v) && v._tag === 'Symbol';

/** A record of the context (a device, `cpu`, `estimate`…). */
export const isRecord = (v: Value): v is { readonly [field: string]: Value } =>
  Predicate.isObject(v) && !isList(v) && !isSym(v);

/** A symbol as its name, any other value as it is: a field typed as symbols holds the name. */
const plain = (v: Value): Value => (isSym(v) ? v.name : v);

/** Whether two values of one type are equal (`==`, `contains`). */
export const equals: {
  (b: Value): (a: Value) => boolean;
  (a: Value, b: Value): boolean;
} = dual(2, (a: Value, b: Value): boolean => {
  const x = plain(a);
  const y = plain(b);
  if (isList(x) && isList(y)) return x.length === y.length && Arr.every(Arr.zip(x, y), ([i, j]) => equals(i, j));
  return x === y;
});
