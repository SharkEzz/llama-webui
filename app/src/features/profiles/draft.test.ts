import type { Profile } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { commandChanged, draftOf, followSaved, isOutdated, keepsForm } from './draft';

const base: Profile = {
  id: 1,
  name: 'Qwen',
  model: 'qwen.gguf',
  args: ['-c', '8192'],
  env: {},
  source: 'ui',
  createdAt: 0,
  updatedAt: 0,
};

test('commandChanged ignores a rename and the timestamps, not the command fields', () => {
  expect(commandChanged(base, { ...base, name: 'Qwen 2', updatedAt: 5 })).toBe(false);
  expect(commandChanged(base, { ...base, args: ['-c', '16384'] })).toBe(true);
  expect(commandChanged(base, { ...base, port: 8081 })).toBe(true);
  expect(commandChanged(base, { ...base, env: { CUDA_VISIBLE_DEVICES: '0' } })).toBe(true);
  expect(commandChanged(base, { ...base, mmproj: 'mmproj.gguf' })).toBe(true);
});

test('a change of draft model or spec type changes the command (#174)', () => {
  expect(commandChanged(base, { ...base, draft: 'MTP/mtp-qwen.gguf' })).toBe(true);
  expect(commandChanged(base, { ...base, specType: 'ngram-mod' })).toBe(true);
  const withDraft: Profile = { ...base, draft: 'MTP/mtp-qwen.gguf', specType: 'draft-mtp' };
  expect(commandChanged(withDraft, { ...withDraft, name: 'Qwen MTP' })).toBe(false);
});

test('a profile saved elsewhere: an untouched form takes it, an edited one keeps its text and says so', () => {
  const newer: Profile = { ...base, args: ['-c', '16384'], updatedAt: 5 };
  const untouched = { draft: draftOf(base), base };
  expect(followSaved(untouched, newer)).toEqual({ draft: draftOf(newer), base: newer });

  const edited = { draft: { ...draftOf(base), name: 'Mine' }, base };
  expect(followSaved(edited, newer)).toBe(edited);
  expect(isOutdated(edited, newer)).toBe(true);

  // Saved again without a change: nothing to warn about.
  const again = { ...base, updatedAt: 5 };
  expect(followSaved(edited, again)).toEqual({ draft: edited.draft, base: again });
});

test('after a save, the list still has the older version for a moment: the form keeps the newer one', () => {
  const saved: Profile = { ...base, args: ['-c', '16384'], updatedAt: 5 };
  const form = { draft: draftOf(saved), base: saved };
  expect(followSaved(form, base)).toBe(form);
  expect(isOutdated(form, base)).toBe(false);
  expect(followSaved({ draft: draftOf(null), base: null }, base).base).toBeNull();
});

test('an address that shows the same form keeps its edits; any other one leaves it', () => {
  // The profile shown without an id in the address (the first one), then written into it.
  expect(keepsForm(base, '', '?id=1')).toBe(true);
  expect(keepsForm(base, '?id=1', '?id=1')).toBe(true);
  expect(keepsForm(base, '?id=1', '?id=2')).toBe(false);
  expect(keepsForm(base, '?id=1', '?new=1')).toBe(false);
  expect(keepsForm(base, '?id=1', '')).toBe(false);
  expect(keepsForm(null, '?new=1', '?new=1')).toBe(true);
  expect(keepsForm(null, '?new=1', '?id=1')).toBe(false);
  // “New profile” over one prefilled from a model starts again empty.
  expect(keepsForm(null, '?new=1&model=/m/a.gguf', '?new=1')).toBe(false);
});
