import { expect, test } from 'vitest';
import { memoryMap } from './fixtures';
import { hopsOf, lit, litHops, MIN_PASS_MS, paceOf, routeOf, visitsOf } from './flow';
import { layoutMap } from './layout';

const map = memoryMap();
const visits = visitsOf(map.steps, layoutMap({ map, width: 1200, scale: 'shared', capacities: new Map() }));

test('visitsOf keeps every step in order, and leaves out one without a place', () => {
  expect(visits.map((v) => v.step)).toEqual(map.steps);
  const drawing = layoutMap({ map, width: 1200, scale: 'shared', capacities: new Map() });
  expect(visitsOf([{ device: 'CUDA9', layer: 0, kind: 'norm' }], drawing)).toEqual([]);
});

test('routeOf counts each change of device, back and forth included', () => {
  expect(routeOf(map.steps)).toEqual({ devices: ['Host', 'CUDA0', 'CUDA1'], hops: 4 });
});

test('hopsOf draws each way between two blocks once', () => {
  expect(hopsOf(visits)).toHaveLength(4);
  expect(hopsOf([...visits, ...visits])).toHaveLength(5);
});

test('paceOf slows a measured token down by a round factor, enough to follow it', () => {
  expect(paceOf(100)).toEqual({ passMs: 5000, slowdown: 500 });
  expect(paceOf(0.2)).toEqual({ passMs: 5000, slowdown: 1 });
  for (const tps of [0.5, 3, 42.7, 900, 100_000]) expect(paceOf(tps).passMs).toBeGreaterThanOrEqual(MIN_PASS_MS);
  expect(paceOf(null).slowdown).toBeNull();
  expect(paceOf(0).slowdown).toBeNull();
});

test('lit ends with the block of the token, the others weaker and once each', () => {
  const now = lit(visits, 9.4);
  expect(now.at(-1)).toEqual({ index: 9, strength: 1 });
  expect(now.slice(0, -1).every((l) => l.strength > 0 && l.strength < 1)).toBe(true);
  expect(new Set(now.map((l) => visits[l.index]?.place.part)).size).toBe(now.length);
  expect(lit(visits, 0)).toEqual([{ index: 0, strength: 1 }]);
  // A position kept from a longer model
  expect(lit(visits, 1e6)).toEqual([]);
});

test('litHops shows a change of device just after it', () => {
  expect(litHops(visits, 0)).toEqual([]);
  expect(litHops(visits, 1)).toHaveLength(1);
  expect(litHops(visits, 1)[0]?.strength).toBe(1);
});
