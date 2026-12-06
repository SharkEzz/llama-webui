import { Array as Arr, Order } from 'effect';
import { describe, expect, it } from 'vitest';
import { fixedOrder, fnv1a, shuffledChoices } from './order.ts';

const ids = Arr.makeBy(300, (i) => `q${i + 1}`);

describe('fnv1a', () => {
  it('is the 32-bit FNV-1a, unsigned', () => {
    expect(fnv1a('')).toBe(0x811c9dc5);
    expect(fnv1a('a')).toBe(0xe40c292c);
    expect(fnv1a('foobar')).toBe(0xbf9cf968);
  });

  it('reads the UTF-8 bytes of the text', () => {
    expect(fnv1a('é')).toBe(fnv1a('é'));
    expect(fnv1a('é')).not.toBe(fnv1a('e'));
  });
});

describe('fixedOrder', () => {
  it('is a permutation', () => {
    const ordered = fixedOrder(ids, (id) => id);
    expect(Arr.sort(ordered, Order.String)).toEqual(Arr.sort(ids, Order.String));
    expect(ordered).toHaveLength(300);
  });

  it('does not depend on the order of the input', () => {
    expect(fixedOrder(Arr.reverse(ids), (id) => id)).toEqual(fixedOrder(ids, (id) => id));
  });

  it('starts the same way on every run', () => {
    expect(
      Arr.take(
        fixedOrder(ids, (id) => id),
        5,
      ),
    ).toMatchInlineSnapshot(`
      [
        "q68",
        "q69",
        "q79",
        "q78",
        "q266",
      ]
    `);
  });
});

describe('shuffledChoices', () => {
  const choices = ['right', 'wrong 1', 'wrong 2', 'wrong 3'];

  it('is deterministic per id', () => {
    expect(shuffledChoices('rec1', choices)).toEqual(shuffledChoices('rec1', choices));
  });

  it('is a permutation whose order[i] is the original index of choices[i]', () => {
    for (const id of ids) {
      const shuffled = shuffledChoices(id, choices);
      expect(Arr.sort(shuffled.order, Order.Number)).toEqual([0, 1, 2, 3]);
      expect(shuffled.choices).toEqual(Arr.map(shuffled.order, (original) => choices[original]));
    }
  });

  it('does not always leave the first choice first', () => {
    const firsts = new Set(Arr.map(ids, (id) => shuffledChoices(id, choices).order[0]));
    expect(firsts.size).toBeGreaterThan(1);
  });
});
