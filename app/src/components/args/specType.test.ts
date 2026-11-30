import { expect, test } from 'vitest';
import { toggleSpecType } from './specType';

test('a type is added at the end and removed where it is (#174)', () => {
  expect(toggleSpecType('', 'draft-mtp')).toBe('draft-mtp');
  expect(toggleSpecType('draft-mtp', 'ngram-mod')).toBe('draft-mtp,ngram-mod');
  expect(toggleSpecType('draft-mtp,ngram-mod', 'draft-mtp')).toBe('ngram-mod');
  expect(toggleSpecType(' draft-mtp , ngram-mod ', 'ngram-mod')).toBe('draft-mtp');
});
