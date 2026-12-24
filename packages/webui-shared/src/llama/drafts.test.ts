import { expect, test } from 'vitest';
import { draftTypeOf, specTypeChoices, specTypeFor } from './drafts.ts';
import { catalogFrom } from './flags.ts';

test('a draft is recognised by its file name (#174)', () => {
  expect(draftTypeOf('MTP/mtp-Qwen3.8-27B-Q4_0.gguf')).toBe('mtp');
  expect(draftTypeOf('dflash-Model-Q8_0.gguf')).toBe('dflash');
  expect(draftTypeOf('eagle3-Model.gguf')).toBe('eagle3');
  expect(draftTypeOf('dspark-Model.gguf')).toBe('dspark');
  expect(draftTypeOf('MTP-Model.gguf')).toBe('mtp');
  expect(draftTypeOf('Model-mtp-Q4_0.gguf')).toBe('mtp');
  expect(draftTypeOf('dspark-dflash-Model.gguf')).toBe('dspark');
});

test('a regular model, a projector and a folder name are not drafts (#174)', () => {
  expect(draftTypeOf('Qwen3.8-27B-UD-Q4_K_XL.gguf')).toBe(null);
  expect(draftTypeOf('mtp-heads/Model-Q4_K_M.gguf')).toBe(null);
  expect(draftTypeOf('smtp-Model.gguf')).toBe(null);
  expect(draftTypeOf('mmproj-mtp-Model-F16.gguf')).toBe(null);
});

test('the spec type a draft calls for (#174)', () => {
  expect(specTypeFor('mtp')).toBe('draft-mtp');
  expect(specTypeFor('eagle3')).toBe('draft-eagle3');
  expect(specTypeFor(null)).toBe('draft-simple');
});

test('the spec types come from the --help of the installed build (#174)', () => {
  const flag = { names: ['--spec-type'], value: 'none,draft-simple,draft-mtp,ngram-mod', help: '', section: '' };
  expect(specTypeChoices(catalogFrom([flag]))).toStrictEqual(['draft-simple', 'draft-mtp', 'ngram-mod']);
  expect(specTypeChoices(catalogFrom([]))).toStrictEqual([]);
  expect(specTypeChoices(catalogFrom([{ names: ['--spec-type'], help: '', section: '' }]))).toStrictEqual([]);
});
