import { expect, test } from 'vitest';
import { pageSections } from './sections';

test('model shortcuts preserve a detail link and omit the default tab', () => {
  const links = pageSections('/models', '?tab=mmproj&open=example.gguf', '');
  expect(links.filter((link) => link.active).map((link) => link.label)).toEqual(['Projectors']);
  expect(links[0]?.to).toEqual({ pathname: '/models', search: 'open=example.gguf' });
  expect(links[2]?.to.search).toBe('tab=draft&open=example.gguf');
});

test('missing and unknown settings tabs fall back to General', () => {
  for (const search of ['', '?tab=unknown']) {
    const links = pageSections('/settings', search, '');
    expect(links.filter((link) => link.active).map((link) => link.label)).toEqual(['General']);
    expect(links[2]?.to.search).toBe('tab=appearance');
  }
});

test('jumping to a section preserves the current sweep', () => {
  const links = pageSections('/tuning', '?sweep=7', '#history');
  expect(links.map((link) => link.label)).toEqual(['Recommendations', 'Sweeps', 'History']);
  expect(links.find((link) => link.active)?.to).toEqual({ pathname: '/tuning', search: '?sweep=7', hash: '#history' });
});

test('shortcuts belong to the parent page only', () => {
  expect(pageSections('/bench', '', '#new').find((link) => link.active)?.label).toBe('New benchmark');
  expect(pageSections('/quality', '', '#new').find((link) => link.active)?.label).toBe('New evaluation');
  for (const path of ['/quality/runs/7', '/quality/compare', '/chat/1', '/']) {
    expect(pageSections(path, '', '')).toEqual([]);
  }
});
