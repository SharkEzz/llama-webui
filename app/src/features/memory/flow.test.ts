import { MiB, type MemoryGroup, type MemoryKind, type MemoryMap } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { memoryMap } from './fixtures';
import { hopsOf, lit, litHops, MIN_PASS_MS, paceOf, paceText, routeOf, visitsOf, within } from './flow';
import { layoutMap } from './layout';

const map = memoryMap();
const drawing = layoutMap({ map, width: 1200, scale: 'shared', capacities: new Map() });
const visits = visitsOf(map, drawing);
const devicesOf = (all: typeof visits) => all.map((v) => v.stops.map((stop) => stop.device));

/** The embeddings in RAM, then a layer split between two cards, its cache on the first one (`-sm row`). */
const splitMap = (): MemoryMap => {
  const group = (layer: number | null, kind: MemoryKind) => ({ layer, kind, bytes: 100 * MiB, tensors: 1 });
  const onCards = (kind: MemoryKind) => ['CUDA0', 'CUDA1'].map((device) => ({ device, layer: 0, kind }));
  const device = (name: string, groups: MemoryGroup[]) => ({
    buffer: { device: name, busId: null, modelBytes: groups.length * 100 * MiB, kvBytes: 0, computeBytes: 0 },
    groups,
    gapBytes: 0,
  });
  return {
    ...map,
    estimated: true,
    devices: [
      device('Host', [group(null, 'embedding')]),
      device('CUDA0', [group(0, 'attention'), group(0, 'ffn'), group(0, 'kv')]),
      device('CUDA1', [group(0, 'attention'), group(0, 'ffn')]),
    ],
    steps: [
      { device: 'Host', layer: null, kind: 'embedding' },
      ...onCards('attention'),
      { device: 'CUDA0', layer: 0, kind: 'kv' },
      ...onCards('ffn'),
    ],
  };
};
const visitsOfSplit = (split: MemoryMap) =>
  visitsOf(split, layoutMap({ map: split, width: 1200, scale: 'shared', capacities: new Map() }));

test('visitsOf keeps every step in order, and leaves out one without a place', () => {
  expect(visits.flatMap(({ layer, kind, stops }) => stops.map(({ device }) => ({ device, layer, kind })))).toEqual(
    map.steps,
  );
  expect(visits).toHaveLength(map.steps.length);
  expect(visitsOf({ steps: [{ device: 'CUDA9', layer: 0, kind: 'norm' }], estimated: false }, drawing)).toEqual([]);
});

test('visitsOf makes one visit of a group split between cards', () => {
  expect(devicesOf(visitsOfSplit(splitMap()))).toEqual([['Host'], ['CUDA0', 'CUDA1'], ['CUDA0'], ['CUDA0', 'CUDA1']]);
});

test('visitsOf keeps apart the devices of a group whose tensors are whole', () => {
  expect(devicesOf(visitsOfSplit({ ...splitMap(), estimated: false }))).toHaveLength(6);
});

test('cards that share a step light up together, and only reaching them is a change of device', () => {
  const split = visitsOfSplit(splitMap());
  expect(routeOf(split)).toEqual({ devices: [['Host'], ['CUDA0', 'CUDA1']], hops: 1 });
  expect(hopsOf(split)).toHaveLength(2);
  expect(litHops(split, 1)).toHaveLength(2);
  expect(lit(split, 1).filter((l) => l.strength === 1)).toHaveLength(2);
});

test('routeOf counts each change of device, back and forth included', () => {
  expect(routeOf(visits)).toEqual({ devices: [['Host'], ['CUDA0'], ['CUDA1']], hops: 4 });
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

test('paceText says that a slow model generates, even without a token in the last sample', () => {
  const text = (phase: Parameters<typeof paceText>[0], tps: number | null) => paceText(phase, tps, paceOf(tps));
  expect(text('generating', 100)).toContain('measured');
  expect(text('generating', 0)).toMatch(/^Generating/);
  expect(text('idle', null)).toMatch(/^Nothing is generated now/);
});

test('lit ends with the block of the token, the others weaker and once each', () => {
  const now = lit(visits, 9.4);
  expect(now.at(-1)).toEqual({ rect: visits[9]?.stops[0]?.place.part, strength: 1 });
  expect(now.slice(0, -1).every((l) => l.strength > 0 && l.strength < 1)).toBe(true);
  expect(new Set(now.map((l) => l.rect)).size).toBe(now.length);
  expect(lit(visits, 0)).toEqual([{ rect: visits[0]?.stops[0]?.place.part, strength: 1 }]);
});

test('a position kept from a longer model is the last step', () => {
  const last = visits.length - 1;
  expect(within(visits, 1e6)).toBe(last);
  expect(within(visits, last + 0.4)).toBe(last + 0.4);
  expect(lit(visits, 1e6)).toEqual(lit(visits, last));
  expect(litHops(visits, 1e6)).toEqual(litHops(visits, last));
  expect(lit([], 3)).toEqual([]);
});

test('litHops shows a change of device just after it', () => {
  expect(litHops(visits, 0)).toEqual([]);
  expect(litHops(visits, 1)).toHaveLength(1);
  expect(litHops(visits, 1)[0]?.strength).toBe(1);
});
