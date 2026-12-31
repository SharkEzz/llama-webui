import { expect, test } from 'vitest';
import { requestOf } from './browser.ts';

const BASE = 'http://127.0.0.1:7860';

test('a request is counted by its kind, its URL without the origin of the app', () => {
  expect(requestOf(`${BASE}/bench`, 'Document', BASE)).toEqual({ kind: 'html', url: '/bench' });
  expect(requestOf(`${BASE}/assets/a.woff2`, 'Font', BASE)).toEqual({ kind: 'font', url: '/assets/a.woff2' });
  expect(requestOf(`${BASE}/api/state`, 'Fetch', BASE)).toEqual({ kind: 'api', url: '/api/state' });
  expect(requestOf(`${BASE}/icon.svg`, undefined, BASE)).toEqual({ kind: 'other', url: '/icon.svg' });
  expect(requestOf('https://example.com/a.js', 'Script', BASE)).toEqual({
    kind: 'js',
    url: 'https://example.com/a.js',
  });
});

test('a resource inlined in the CSS is not a request, whatever its base64 spells', () => {
  expect(requestOf('data:font/woff2;base64,d09GMgABAAAAAAYc', 'Font', BASE)).toBeNull();
  expect(requestOf('data:font/woff2;base64,d09G/api/AAAA', 'Font', BASE)).toBeNull();
});
