import { expect, test } from 'vitest';
import { propsRetry } from './props';

test('propsRetry asks /props again when an external server ends the load it was found in, not when it holds them', () => {
  // Found while loading: /props answered 503, nothing is held
  const found = { loaded: false, n: 0 };
  expect(propsRetry(found, { loaded: false, missing: true })).toBe(found);
  const loaded = propsRetry(found, { loaded: true, missing: true });
  expect(loaded).toEqual({ loaded: true, n: 1 });
  // Nothing more to ask while it stays loaded, whatever is held
  expect(propsRetry(loaded, { loaded: true, missing: true })).toBe(loaded);
  // A tick without an answer, then one again, its props held: no reread
  const missed = propsRetry(loaded, { loaded: false, missing: false });
  expect(missed).toEqual({ loaded: false, n: 1 });
  expect(propsRetry(missed, { loaded: true, missing: false })).toEqual({ loaded: true, n: 1 });
  // Without props (the first read failed): asked again
  expect(propsRetry(missed, { loaded: true, missing: true })).toEqual({ loaded: true, n: 2 });
});
