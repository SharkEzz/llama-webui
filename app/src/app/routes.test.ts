import { expect, test } from 'vitest';
import { isFullWidth, isOff, navGroups, ROUTES } from './routes';

test('navGroups splits consecutive entries of the same group', () => {
  const routes = [
    { path: 'a', group: 'x' },
    { path: 'b', group: 'x' },
    { path: 'c', group: 'y' },
    { path: 'd', group: 'x' },
  ];
  expect(navGroups(routes).map((g) => g.map((r) => r.path))).toEqual([['a', 'b'], ['c'], ['d']]);
  expect(navGroups([])).toEqual([]);
});

test('each sidebar group is contiguous, so it renders once', () => {
  const groups = navGroups(ROUTES).map((g) => g[0]!.group);
  expect(new Set(groups).size).toBe(groups.length);
});

test('Settings is the only entry of the settings group, and the last one', () => {
  expect(ROUTES.filter((r) => r.group === 'settings').map((r) => r.path)).toEqual(['/settings']);
  expect(ROUTES.at(-1)!.path).toBe('/settings');
});

test('only chat, a conversation, the topology, the memory map and the logs take the full width of a very wide window', () => {
  expect(ROUTES.filter((r) => isFullWidth(r.path)).map((r) => r.path)).toEqual([
    '/chat',
    '/topology',
    '/memory',
    '/logs',
  ]);
  expect(isFullWidth('/chat/12')).toBe(true);
  expect(isFullWidth('/chats')).toBe(false);
  expect(isFullWidth('/quality/runs/1')).toBe(false);
});

test('keeps quick links first and every page in exactly one group', () => {
  expect(navGroups(ROUTES).map((group) => group.map((route) => route.path))).toEqual([
    ['/', '/chat', '/server'],
    ['/models', '/profiles'],
    ['/system', '/topology', '/memory', '/logs'],
    ['/bench', '/quality', '/tuning'],
    ['/settings'],
  ]);
});

test('an external server turns off the pages that need one started from a profile, and only them', () => {
  const external = { kind: 'external', pid: null, port: 8080 } as const;
  expect(ROUTES.filter((r) => isOff(r.path, external)).map((r) => r.path)).toEqual([
    '/memory',
    '/bench',
    '/quality',
    '/tuning',
  ]);
  expect(ROUTES.some((r) => isOff(r.path, { kind: 'idle' }) || isOff(r.path, undefined))).toBe(false);
});
