import { expect, test } from 'vitest';
import { memoryMap } from './fixtures';
import { layoutMap } from './layout';
import { blockTitle, isSelected, type Selection, selectionIn, selectionOf } from './names';

const blocks = (width: number, device: string) =>
  layoutMap({ map: memoryMap(), width, scale: 'shared', capacities: new Map() }).strips.find(
    (s) => s.device.buffer.device === device,
  )?.blocks ?? [];

test('blockTitle names layers, caches, what is outside of the layers and the sections', () => {
  expect(blocks(1200, 'CUDA0').map(blockTitle)).toEqual([
    'Layer 0',
    'Layer 1',
    'Layer 0, cache',
    'Layer 1, cache',
    'Compute buffers',
  ]);
  expect(blocks(1200, 'CUDA1').map(blockTitle)[0]).toBe('Output');
  expect(blocks(20, 'CUDA0').map(blockTitle)).toContain('Layers 0–1, cache');
});

test('a selected layer is selected wherever it is', () => {
  const [first, second, cache, , compute] = blocks(1200, 'CUDA0');
  if (!first || !second || !cache || !compute) throw new Error('no block');
  const selection = selectionOf(first, null);
  expect(selection).toEqual({ kind: 'layer', layer: 0, among: [0] });
  expect([first, second, cache, compute].map((b) => isSelected(b, selection))).toEqual([true, false, true, false]);
  expect(selectionOf(compute, selection)).toEqual({ kind: 'section', section: 'compute', device: 'CUDA0' });
});

test('a block of several layers keeps the one already open', () => {
  const joined = blocks(20, 'CUDA0').find((b) => b.layers.length === 2);
  if (!joined) throw new Error('no joined block');
  expect(selectionOf(joined, null)).toEqual({ kind: 'layer', layer: 0, among: [0, 1] });
  expect(selectionOf(joined, { kind: 'layer', layer: 1, among: [1] })).toMatchObject({ layer: 1 });
});

test('selectionIn keeps what a new map still has', () => {
  const map = memoryMap();
  const layer: Selection = { kind: 'layer', layer: 2, among: [2, 3] };
  expect(selectionIn(map, layer)).toBe(layer);
  expect(selectionIn(map, { kind: 'layer', layer: 3, among: [3, 4, 5] })).toEqual({
    kind: 'layer',
    layer: 3,
    among: [3],
  });
  expect(selectionIn(map, { kind: 'layer', layer: 4, among: [3, 4] })).toBeNull();
  const outside: Selection = { kind: 'layer', layer: null, among: [] };
  expect(selectionIn(map, outside)).toBe(outside);
  for (const section of ['compute', 'rest'] as const) {
    const total: Selection = { kind: 'section', section, device: 'CUDA0' };
    expect(selectionIn(map, total)).toBe(total);
    expect(selectionIn(map, { ...total, device: 'CUDA7' })).toBeNull();
  }
  expect(selectionIn(map, { kind: 'section', section: 'draft', device: 'CUDA0' })).toBeNull();
});
