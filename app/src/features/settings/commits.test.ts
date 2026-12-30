import type { LlamaCommit } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { areaCounts, commitUrl, filterCommits, OTHER, versionName } from './commits';

const commit = (id: string, title: string, areas: ReadonlyArray<string>, tag: string | null = null): LlamaCommit => ({
  id,
  title,
  areas,
  pr: null,
  author: 'Ann',
  at: 0,
  tag,
});
const COMMITS = [
  commit('1', 'server : fix a crash', ['server'], 'b12'),
  commit('2', 'cuda, tests: faster', ['cuda', 'tests']),
  commit('3', 'server : new endpoint', ['server']),
  commit('4', 'Add a model', []),
  commit('5', 'Add another model', []),
  commit('6', 'Add a third model', []),
];
const ids = (areas: ReadonlyArray<string>, text = '') =>
  filterCommits(COMMITS, { areas: new Set(areas), text }).map((c) => c.id);

test('the areas are the most frequent first, the commits without one last whatever their number', () => {
  expect(areaCounts(COMMITS)).toEqual([
    { area: 'server', count: 2 },
    { area: 'cuda', count: 1 },
    { area: 'tests', count: 1 },
    { area: OTHER, count: 3 },
  ]);
  expect(areaCounts([])).toEqual([]);
});

test('several areas add up, and the words of the search all have to be there', () => {
  expect(ids([])).toHaveLength(6);
  expect(ids(['cuda', 'server'])).toEqual(['1', '2', '3']);
  expect(ids([OTHER])).toEqual(['4', '5', '6']);
  expect(ids([], '  CRASH server ')).toEqual(['1']);
  expect(ids(['cuda'], 'crash')).toEqual([]);
  expect(ids([], 'b12')).toEqual(['1']);
});

test('a commit links to its pull request, else to itself', () => {
  expect(commitUrl({ id: 'abc', pr: 12 })).toBe('https://github.com/ggml-org/llama.cpp/pull/12');
  expect(commitUrl({ id: 'abc', pr: null })).toBe('https://github.com/ggml-org/llama.cpp/commit/abc');
  expect(versionName({ id: '533fce6b4d613fcd', number: 13811 })).toBe('b13811 (533fce6b4)');
});
