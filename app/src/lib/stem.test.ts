import { expect, test } from 'vitest';
import { stem } from './stem';

test('stem names a model from its path, without the number of a shard', () => {
  expect(stem('/models/org/repo/Q8_0/repo-Q8_0-00001-of-00003.gguf')).toBe('repo-Q8_0');
  expect(stem('m.gguf')).toBe('m');
  // Only a shard's number at the end of the name.
  expect(stem('/x/m-00001-of-00003-v2.gguf')).toBe('m-00001-of-00003-v2');
});
