import { Array as Arr, Option, Record as Rec } from 'effect';
import { dual } from 'effect/Function';

/**
 * The type of a value of the language. `Empty` is the type of `[]`, which any list accepts. `Optional` is a value that
 * may be unknown (`null`): never nested, an optional of an optional is that optional.
 */
export type Type =
  | { readonly _tag: 'Number' }
  | { readonly _tag: 'Boolean' }
  | { readonly _tag: 'String' }
  | { readonly _tag: 'Symbols'; readonly names: ReadonlyArray<string> }
  | { readonly _tag: 'List'; readonly of: Type }
  | { readonly _tag: 'Empty' }
  | { readonly _tag: 'Record'; readonly fields: Readonly<Record<string, Type>> }
  | { readonly _tag: 'Optional'; readonly of: Type };

export const NUMBER: Type = { _tag: 'Number' };
export const BOOLEAN: Type = { _tag: 'Boolean' };
export const STRING: Type = { _tag: 'String' };
export const EMPTY: Type = { _tag: 'Empty' };
export const symbols = (names: ReadonlyArray<string>): Type => ({ _tag: 'Symbols', names });
export const listOf = (of: Type): Type => ({ _tag: 'List', of });
/** A value of type `of` that may be unknown. */
export const optional = (of: Type): Type => (of._tag === 'Optional' ? of : { _tag: 'Optional', of });
/** The type under an optional, any other type as it is. */
export const bare = (t: Type): Type => (t._tag === 'Optional' ? t.of : t);

/** A number, a boolean, a string or a symbol: what `==` compares. */
export const isScalar = (t: Type): boolean =>
  t._tag === 'Number' || t._tag === 'Boolean' || t._tag === 'String' || t._tag === 'Symbols';

const sameFields = (a: Readonly<Record<string, Type>>, b: Readonly<Record<string, Type>>): boolean =>
  Rec.size(a) === Rec.size(b) &&
  Arr.every(Rec.toEntries(a), ([k, t]) => {
    const u = b[k];
    return u !== undefined && Option.isSome(join(t, u));
  });

/**
 * The type of a value that is either an `a` or a `b` (the two branches of an `if`, the items of a list): symbols join
 * into one set, `[]` joins any list. None when they differ.
 */
export const join: {
  (b: Type): (a: Type) => Option.Option<Type>;
  (a: Type, b: Type): Option.Option<Type>;
} = dual(2, (a: Type, b: Type): Option.Option<Type> => {
  if (a._tag === 'Optional' || b._tag === 'Optional') return Option.map(join(bare(a), bare(b)), optional);
  if (a._tag === 'Empty' && (b._tag === 'Empty' || b._tag === 'List')) return Option.some(b);
  if (b._tag === 'Empty' && a._tag === 'List') return Option.some(a);
  if (a._tag === 'Symbols' && b._tag === 'Symbols') return Option.some(symbols(Arr.union(a.names, b.names)));
  if (a._tag === 'List' && b._tag === 'List') return Option.map(join(a.of, b.of), listOf);
  if (a._tag === 'Record' && b._tag === 'Record')
    return sameFields(a.fields, b.fields) ? Option.some(a) : Option.none();
  return a._tag === b._tag ? Option.some(a) : Option.none();
});

/** Whether a value of type `actual` may stand where `expected` is asked: only an optional accepts an optional. */
export const accepts: {
  (actual: Type): (expected: Type) => boolean;
  (expected: Type, actual: Type): boolean;
} = dual(2, (expected: Type, actual: Type): boolean => {
  if (expected._tag === 'Optional') return accepts(expected.of, bare(actual));
  if (actual._tag === 'Optional') return false;
  switch (expected._tag) {
    case 'Symbols':
      return actual._tag === 'Symbols' && Arr.every(actual.names, (n) => Arr.contains(expected.names, n));
    case 'List':
      return actual._tag === 'Empty' || (actual._tag === 'List' && accepts(expected.of, actual.of));
    case 'Record':
      return actual._tag === 'Record' && sameFields(expected.fields, actual.fields);
    default:
      return expected._tag === actual._tag;
  }
});

/** `a`, `a or b`, `a, b or c`. */
export const either = (words: ReadonlyArray<string>): string =>
  Option.match(Arr.last(words), {
    onNone: () => '',
    onSome: (last) => (words.length === 1 ? last : `${Arr.join(Arr.dropRight(words, 1), ', ')} or ${last}`),
  });

/** The type as a message names it: `a number`, `f16 or q8_0`, `a list of numbers`. */
export const show = (t: Type): string => {
  switch (t._tag) {
    case 'Number':
      return 'a number';
    case 'Boolean':
      return 'a boolean';
    case 'String':
      return 'a string';
    case 'Symbols':
      return either(t.names);
    case 'List':
      return t.of._tag === 'List' || t.of._tag === 'Symbols' || t.of._tag === 'Record'
        ? 'a list'
        : `a list of ${plural(t.of)}`;
    case 'Empty':
      return 'an empty list';
    case 'Record':
      return 'a record';
    case 'Optional':
      return `${show(t.of)} that may be unknown`;
  }
};

const plural = (t: Type): string =>
  t._tag === 'Optional'
    ? `${plural(t.of)} that may be unknown`
    : t._tag === 'Number'
      ? 'numbers'
      : t._tag === 'Boolean'
        ? 'booleans'
        : 'strings';
