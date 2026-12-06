import { Array as Arr, Order } from 'effect';
import { dual } from 'effect/Function';

/** The seed of every order of the quality benchmarks: changing it changes which questions a size keeps. */
export const ORDER_SEED = 'llama-webui-quality-v1';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const encoder = new TextEncoder();

/** The 32-bit FNV-1a hash of the UTF-8 bytes of `text`, unsigned. */
export const fnv1a = (text: string): number => {
  let hash = FNV_OFFSET;
  for (const byte of encoder.encode(text)) {
    hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0;
  }
  return hash;
};

interface Keyed<A> {
  readonly item: A;
  readonly id: string;
  readonly key: number;
}

const byHashThenId = Order.combine(
  Order.mapInput(Order.Number, (entry: Keyed<unknown>) => entry.key),
  Order.mapInput(Order.String, (entry: Keyed<unknown>) => entry.id),
);

/**
 * `items` sorted by the hash of `<seed>:<id>`, then by id: the same whatever the order they come in, and the first N of
 * it are the first N of any longer prefix, so a smaller run is included in a larger one.
 */
export const fixedOrder: {
  <A>(id: (item: A) => string): (items: ReadonlyArray<A>) => ReadonlyArray<A>;
  <A>(items: ReadonlyArray<A>, id: (item: A) => string): ReadonlyArray<A>;
} = dual(2, <A>(items: ReadonlyArray<A>, id: (item: A) => string): ReadonlyArray<A> =>
  Arr.map(
    Arr.sort(
      Arr.map(items, (item): Keyed<A> => ({ item, id: id(item), key: fnv1a(`${ORDER_SEED}:${id(item)}`) })),
      byHashThenId,
    ),
    (entry) => entry.item,
  ),
);

/** mulberry32: a small generator of numbers in [0, 1) from a 32-bit seed. */
const generator = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** `shuffledChoices`: the choices in their new order, and where each one was. */
export interface Shuffled {
  readonly choices: ReadonlyArray<string>;
  /** `order[i]` is the index in the original choices of the choice now at `i`. */
  readonly order: ReadonlyArray<number>;
}

/** The choices of question `id` in an order that depends only on `id` (the same for every run). */
export const shuffledChoices: {
  (choices: ReadonlyArray<string>): (id: string) => Shuffled;
  (id: string, choices: ReadonlyArray<string>): Shuffled;
} = dual(2, (id: string, choices: ReadonlyArray<string>): Shuffled => {
  const next = generator(fnv1a(`${ORDER_SEED}:choices:${id}`));
  // Each choice draws a key, in its own order; sorted by key (then index), they are shuffled the same way every time.
  const keyed = Arr.map(choices, (choice, index) => ({ choice, index, key: next() }));
  const shuffled = Arr.sort(
    keyed,
    Order.combine(
      Order.mapInput(Order.Number, (entry: (typeof keyed)[number]) => entry.key),
      Order.mapInput(Order.Number, (entry: (typeof keyed)[number]) => entry.index),
    ),
  );
  return { choices: Arr.map(shuffled, (entry) => entry.choice), order: Arr.map(shuffled, (entry) => entry.index) };
});
