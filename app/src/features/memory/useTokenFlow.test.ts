import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { memoryMap } from './fixtures';
import { visitsOf } from './flow';
import { layoutMap } from './layout';
import { followToken, useToken } from './useTokenFlow';

// The page's theme reads the browser when it is imported; the ink is given here.
vi.mock('@/lib/theme', () => ({ useTheme: () => 'dark' }));

const map = memoryMap();
const visits = visitsOf(map, layoutMap({ map, width: 1200, scale: 'shared', capacities: new Map() }));
const drawing = { visits, width: 1200, height: 600, ink: '#000' };
const canvas = () => {
  // A context that takes every call and draws nothing
  const context = new Proxy({}, { get: () => () => undefined, set: () => true }) as CanvasRenderingContext2D;
  return { width: 0, height: 0, getContext: () => context };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  useToken.setState({ position: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the token goes on from where it was, and stays where it stops', () => {
  useToken.setState({ position: 3 });
  const stop = followToken(canvas(), drawing, (ms) => ms / 100);
  vi.advanceTimersByTime(400);
  stop();
  expect(useToken.getState().position).toBeCloseTo(7, 6);
});

test('the slider moved while the token runs is not undone by the stop that follows', () => {
  const stop = followToken(canvas(), drawing, (ms) => ms / 100);
  vi.advanceTimersByTime(200);
  useToken.setState({ position: 15 });
  stop();
  expect(useToken.getState().position).toBe(15);
});

test('a token still running goes on from where the slider put it', () => {
  const stop = followToken(canvas(), drawing, (ms) => ms / 100);
  useToken.setState({ position: 10 });
  vi.advanceTimersByTime(200);
  stop();
  expect(useToken.getState().position).toBeCloseTo(12, 6);
});
