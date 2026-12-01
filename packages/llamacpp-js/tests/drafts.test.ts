import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftTypeOf, specTypeChoices, specTypeFor } from '../src/drafts.ts';
import { catalogFrom } from '../src/flags.ts';

test('a draft is recognised by its file name (#174)', () => {
  assert.equal(draftTypeOf('MTP/mtp-Qwen3.8-27B-Q4_0.gguf'), 'mtp');
  assert.equal(draftTypeOf('dflash-Model-Q8_0.gguf'), 'dflash');
  assert.equal(draftTypeOf('eagle3-Model.gguf'), 'eagle3');
  assert.equal(draftTypeOf('dspark-Model.gguf'), 'dspark');
  assert.equal(draftTypeOf('MTP-Model.gguf'), 'mtp');
  assert.equal(draftTypeOf('Model-mtp-Q4_0.gguf'), 'mtp');
  assert.equal(draftTypeOf('dspark-dflash-Model.gguf'), 'dspark');
});

test('a regular model, a projector and a folder name are not drafts (#174)', () => {
  assert.equal(draftTypeOf('Qwen3.8-27B-UD-Q4_K_XL.gguf'), null);
  assert.equal(draftTypeOf('mtp-heads/Model-Q4_K_M.gguf'), null);
  assert.equal(draftTypeOf('smtp-Model.gguf'), null);
  assert.equal(draftTypeOf('mmproj-mtp-Model-F16.gguf'), null);
});

test('the spec type a draft calls for (#174)', () => {
  assert.equal(specTypeFor('mtp'), 'draft-mtp');
  assert.equal(specTypeFor('eagle3'), 'draft-eagle3');
  assert.equal(specTypeFor(null), 'draft-simple');
});

test('the spec types come from the --help of the installed build (#174)', () => {
  const flag = { names: ['--spec-type'], value: 'none,draft-simple,draft-mtp,ngram-mod', help: '', section: '' };
  assert.deepEqual(specTypeChoices(catalogFrom([flag])), ['draft-simple', 'draft-mtp', 'ngram-mod']);
  assert.deepEqual(specTypeChoices(catalogFrom([])), []);
  assert.deepEqual(specTypeChoices(catalogFrom([{ names: ['--spec-type'], help: '', section: '' }])), []);
});
