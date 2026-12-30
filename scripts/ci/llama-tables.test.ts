import { expect, test } from 'vitest';
import type { Arch } from './llama-source.ts';
import { archGaps, type ArchTables, compareTables, isUpToDate, reportOf } from './llama-tables.ts';

const arch = (name: string, facts: Partial<Arch> = {}): Arch => ({
  name,
  window: null,
  householders: null,
  lazy: false,
  caches: [],
  ...facts,
});

const TABLES: ArchTables = {
  windows: { gemma3: 'every 6', lfm2: 'every 0' },
  readWindows: { lfm2: 'its own code' },
  householders: { nemochonk: 3 },
  lazy: new Set(['gemma4']),
  caches: { deepseek4: 'llama_kv_cache_dsv4' },
};

const ARCHS = [
  arch('llama'),
  arch('gemma3', { window: 'every 6' }),
  arch('gemma4', { lazy: true }),
  arch('lfm2', { window: 'its own code' }),
  arch('nemochonk', { householders: 3 }),
  arch('deepseek4', { caches: ['llama_kv_cache_dsv4'] }),
];

test('nothing to say of tables that match', () => {
  expect(archGaps(ARCHS, TABLES)).toEqual([]);
});

test('a new architecture is named only when it needs an entry', () => {
  expect(archGaps([...ARCHS, arch('plain')], TABLES)).toEqual([]);
  const fresh = arch('fresh', { window: 'every 3', householders: 2, lazy: true, caches: ['llama_kv_cache_new'] });
  expect(archGaps([...ARCHS, fresh], TABLES)).toEqual([
    '`fresh`, full-attention layers beside the sliding window: llama.cpp has every 3, llama-webui none',
    '`fresh`, Householder reflections: llama.cpp has 2, llama-webui none',
    '`fresh`, table read on demand: llama.cpp has one, llama-webui none',
    '`fresh`, cache of its own: llama.cpp has llama_kv_cache_new, llama-webui none',
  ]);
});

test('an architecture that changed, and one that is gone', () => {
  const changed = ARCHS.filter(({ name }) => name !== 'gemma4').map((known) =>
    known.name === 'lfm2' ? arch('lfm2', { window: 'every 2' }) : known,
  );
  expect(archGaps(changed, TABLES)).toEqual([
    '`lfm2`, full-attention layers beside the sliding window: llama.cpp has every 2, llama-webui its own code',
    '`gemma4`: llama.cpp no longer loads it',
  ]);
});

test('a source that cannot be read fails the check and says which comparison was not made', () => {
  const sections = compareTables({ read: () => '', list: () => [] });
  expect(sections.map(({ title }) => title)).toEqual(['Architectures', 'Quantizations', 'Constants']);
  expect(isUpToDate(sections)).toBe(false);
  const report = reportOf(sections);
  expect(report).toContain('no architecture name in src/llama-arch.cpp');
  expect(report).toContain('### Quantizations');
  expect(report).not.toContain('They all match');
});

test('the report lists the gaps under the files to change', () => {
  const report = reportOf([
    { title: 'Architectures', files: ['a.ts', 'b.ts'], gaps: ['`fresh`: a gap'], unreadable: null },
    { title: 'Constants', files: ['c.ts'], gaps: [], unreadable: null },
  ]);
  expect(report).toBe(
    '## Tables copied from llama.cpp\n\n### Architectures\n\nIn `a.ts`, `b.ts`.\n\n- `fresh`: a gap\n',
  );
  expect(reportOf([])).toContain('They all match its source.');
});
