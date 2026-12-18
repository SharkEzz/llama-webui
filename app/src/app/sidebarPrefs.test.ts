import { expect, test } from 'vitest';
import { parseCollapsed, parseFolded, useSidebar } from './sidebarPrefs';

test('parseCollapsed: the sidebar is expanded unless the browser stored "collapsed"', () => {
  expect(parseCollapsed(null)).toBe(false);
  expect(parseCollapsed('expanded')).toBe(false);
  expect(parseCollapsed('collapsed')).toBe(true);
  expect(parseCollapsed('true')).toBe(false);
  expect(parseCollapsed('')).toBe(false);
});

test('only known groups can be folded and all start open', () => {
  expect(parseFolded(null)).toEqual([]);
  expect(parseFolded('')).toEqual([]);
  expect(parseFolded('unknown,library,overview,monitor,settings,toString')).toEqual(['library', 'monitor']);
});

test('folding a group leaves the other groups and the compact layout alone', () => {
  const { setOpen, collapsed } = useSidebar.getState();
  setOpen('library', false);
  setOpen('monitor', false);
  setOpen('library', true);
  expect(useSidebar.getState().folded).toEqual(['monitor']);
  expect(useSidebar.getState().collapsed).toBe(collapsed);
  setOpen('monitor', true);
});
