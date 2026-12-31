import { bufferBytes, MiB, type MemoryTensor } from '@llama-webui/shared';
import { describe, expect, test } from 'vitest';
import { BUS_0, BUS_1, memoryMap } from './fixtures';
import { kindsIn, parseQuery } from './kinds';
import {
  axisOf,
  type Block,
  type Filter,
  keeps,
  kept,
  layerRange,
  layoutMap,
  MIN_BLOCK,
  neighbor,
  tensorRuns,
} from './layout';

const CAPACITIES = new Map([
  [BUS_0, 4096 * MiB],
  [BUS_1, 3072 * MiB],
]);
const draw = (width: number, scale: 'shared' | 'fill' = 'shared') =>
  layoutMap({ map: memoryMap(), width, scale, capacities: CAPACITIES });
const blocksOf = (width: number, device: string) =>
  draw(width).strips.find((s) => s.device.buffer.device === device)?.blocks ?? [];
const filter = (search: string, kinds: Filter['kinds'] = null): Filter => ({ kinds, query: parseQuery(search) });
const total = (items: readonly { bytes: number }[]) => items.reduce((n, i) => n + i.bytes, 0);

describe('layoutMap', () => {
  test.each([1200, 330, 40])('every byte is drawn, in proportion, at %i px', (width) => {
    for (const { device, blocks, capacity } of draw(width).strips) {
      const own = blocks.filter((b) => b.section !== 'rest');
      expect(total(own)).toBe(bufferBytes(device.buffer));
      expect(total(blocks)).toBe(capacity ?? bufferBytes(device.buffer));
      for (const block of blocks) {
        expect(block.rect.w).toBeCloseTo((block.bytes * width) / (4096 * MiB), 6);
        if (block.groups.length === 0) continue;
        expect(total(block.parts)).toBe(block.bytes);
        for (const part of block.parts)
          expect(part.rect.w * part.rect.h).toBeCloseTo((block.rect.w * block.rect.h * part.bytes) / block.bytes, 6);
      }
    }
  });

  test('blocks follow each other without a hole, weights first and the rest of the card last', () => {
    const blocks = blocksOf(1200, 'CUDA1');
    let x = 0;
    for (const block of blocks) {
      expect(block.rect.x).toBeCloseTo(x, 6);
      x += block.rect.w;
    }
    expect([...new Set(blocks.map((b) => b.section))]).toEqual(['weights', 'gap', 'cache', 'compute', 'rest']);
  });

  test('neighbors too narrow to be seen are one block, which never mixes two sections', () => {
    const blocks = blocksOf(60, 'CUDA0');
    const caches = blocks.filter((b) => b.section === 'cache');
    expect(caches.map((b) => b.layers)).toEqual([[0, 1]]);
    expect(caches[0]?.rect.w).toBeLessThan(MIN_BLOCK);
    expect(
      blocksOf(1200, 'CUDA0')
        .filter((b) => b.section === 'cache')
        .map((b) => b.layers),
    ).toEqual([[0], [1]]);
  });

  test('layers never join what is outside of them, which would have no way to be opened', () => {
    for (const width of [330, 60, 5]) {
      const drawing = layoutMap({
        map: memoryMap(),
        width,
        scale: 'shared',
        capacities: new Map([[BUS_0, 80 * 1024 * MiB]]),
      });
      for (const { groups } of drawing.strips.flatMap((s) => s.blocks))
        expect(new Set(groups.map((g) => g.layer === null)).size).toBeLessThan(2);
    }
  });

  test('tensors that take more than their buffer leave that much less of the card', () => {
    const buffer = { device: 'CUDA0', busId: BUS_0, modelBytes: 280 * MiB, kvBytes: 0, computeBytes: 0 };
    const groups = [{ layer: 0, kind: 'ffn' as const, bytes: 300 * MiB, tensors: 1 }];
    const [strip] = layoutMap({
      map: { ...memoryMap(), devices: [{ buffer, groups, gapBytes: -20 * MiB }] },
      width: 1000,
      scale: 'shared',
      capacities: new Map([[BUS_0, 1000 * MiB]]),
    }).strips;
    expect(strip?.blocks.map((b) => [b.section, b.bytes / MiB, Math.round(b.rect.w)])).toEqual([
      ['weights', 300, 300],
      ['rest', 700, 700],
    ]);
  });

  test('the parts of a layer too low to be seen are one part, at the top', () => {
    const parts = blocksOf(1200, 'CUDA0')[0]?.parts ?? [];
    expect(parts.map((p) => p.kinds)).toEqual([['experts'], ['attention'], ['ffn', 'norm']]);
    expect(parts[2]?.rect.y).toBeCloseTo(blocksOf(1200, 'CUDA0')[0]?.rect.y ?? Number.NaN, 6);
  });

  test('filling the width gives each device its own scale, without the rest of the card', () => {
    for (const { blocks } of draw(1000, 'fill').strips) {
      expect(blocks.some((b) => b.section === 'rest')).toBe(false);
      const last = blocks.at(-1);
      expect((last?.rect.x ?? 0) + (last?.rect.w ?? 0)).toBeCloseTo(1000, 6);
    }
  });

  test('every group has a place, inside its block', () => {
    for (const width of [1200, 40]) {
      const drawing = draw(width);
      const groups = memoryMap().devices.flatMap((d) => d.groups);
      expect(drawing.places.size).toBe(groups.length);
      for (const { part, block } of drawing.places.values()) {
        expect(part.y).toBeGreaterThanOrEqual(block.y - 1e-6);
        expect(part.y + part.h).toBeLessThanOrEqual(block.y + block.h + 1e-6);
      }
    }
  });

  test('a device without memory of the model has no strip', () => {
    const map = memoryMap();
    const buffer = { device: 'CUDA2', busId: null, modelBytes: 0, kvBytes: 0, computeBytes: 0 };
    const drawing = layoutMap({
      map: { ...map, devices: [...map.devices, { buffer, groups: [], gapBytes: 0 }] },
      width: 500,
      scale: 'shared',
      capacities: CAPACITIES,
    });
    expect(drawing.strips.map((s) => s.device.buffer.device)).toEqual(['Host', 'CUDA0', 'CUDA1']);
  });
});

test('axisOf numbers the layers, and a joined block only when its range fits', () => {
  const wide = draw(1200).strips[1];
  const narrow = draw(60).strips[1];
  if (!wide || !narrow) throw new Error('no strip');
  expect(axisOf(wide, 1200).layers.map((l) => l.text)).toEqual(['0', '1', '0', '1']);
  expect(axisOf(wide, 1200).sections.map((l) => l.text)).toEqual(['Weights', 'Caches', 'Compute buffers']);
  expect(axisOf(narrow, 60).layers.map((l) => l.text)).toEqual(['0']);
});

test('layerRange', () => {
  expect(layerRange([3, 4, 5, 9, 4])).toBe('3–5, 9');
  expect(layerRange([])).toBe('');
});

describe('keeps', () => {
  const [first, second] = blocksOf(1200, 'CUDA0');
  const compute = blocksOf(1200, 'CUDA0').find((b) => b.section === 'compute');
  const keepsAll = (f: Filter, block: Block | undefined) =>
    block !== undefined && keeps(f, block, block.groups.length === 0 ? null : block.groups.map((g) => g.kind));

  test('a layer, a kind, a tensor name, a device, a section', () => {
    expect(keepsAll(filter('layer 1'), first)).toBe(false);
    expect(keepsAll(filter('1'), second)).toBe(true);
    expect(keepsAll(filter('experts'), second)).toBe(false);
    expect(keepsAll(filter('blk.0.ffn_down_exps'), first)).toBe(true);
    expect(keepsAll(filter('cuda1'), first)).toBe(false);
    expect(keepsAll(filter('cuda0'), first)).toBe(true);
    expect(keepsAll(filter('compute'), compute)).toBe(true);
    expect(keepsAll(filter('compute'), first)).toBe(false);
  });

  test('the chosen kinds leave out what has none', () => {
    const f = filter('', new Set(['attention'] as const));
    expect(first && keeps(f, first, ['attention'])).toBe(true);
    expect(first && keeps(f, first, ['experts'])).toBe(false);
    expect(keepsAll(f, compute)).toBe(false);
  });

  test('kept counts only the bytes that match', () => {
    expect(kept(draw(1200), filter('experts'))).toEqual({ blocks: 4, bytes: 4 * 557 * MiB });
    expect(kept(draw(1200), filter('0 kv'))).toEqual({ blocks: 1, bytes: 80 * MiB });
    expect(kept(draw(1200), filter('zzz'))).toEqual({ blocks: 0, bytes: 0 });
  });
});

test('parseQuery reads a layer, a kind and a tensor name', () => {
  expect(parseQuery(' Layer 12 ')).toEqual({ layer: 12, kinds: null, text: '' });
  expect(parseQuery('blk.3.attn_q')).toEqual({ layer: 3, kinds: ['attention', 'ssm'], text: '' });
  expect(parseQuery('attn_norm').kinds).toEqual(['norm']);
  expect(parseQuery('blk.3.attn_output_norm.weight').kinds).toEqual(['norm']);
  expect(parseQuery('attn_output.weight').kinds).toEqual(['attention', 'ssm']);
  // As the server sorts them, whatever else their name holds
  expect(parseQuery('ffn_norm_exps').kinds).toEqual(['norm']);
  expect(parseQuery('attn_rot_embd').kinds).toEqual(['attention', 'ssm']);
  for (const name of ['exps', 'down_exps', 'ffn_exps', 'blk.3.ffn_gate_up_exps.weight'])
    expect(parseQuery(name).kinds, name).toEqual(['experts']);
  expect(parseQuery('ffn').kinds).toEqual(['ffn']);
  expect(parseQuery('cache_k').kinds).toEqual(['kv']);
  // Outside of the layers, as the server sorts them
  for (const name of ['output.weight', 'output_norm.weight', 'output_n'])
    expect(parseQuery(name).kinds).toEqual(['output']);
  for (const name of ['token_embd.weight', 'per_layer_model_proj.weight'])
    expect(parseQuery(name).kinds).toEqual(['embedding', 'on-demand']);
  expect(parseQuery('CUDA0')).toEqual({ layer: null, kinds: null, text: 'cuda0' });
});

test('kindsIn gives up the kinds a new map does not have', () => {
  const chosen = new Set(['experts', 'ssm'] as const);
  expect(kindsIn(memoryMap(), chosen)).toEqual(new Set(['experts']));
  expect(kindsIn(memoryMap(), new Set(['ssm'] as const))).toBeNull();
  expect(kindsIn(memoryMap(), null)).toBeNull();
  const present = new Set(['experts'] as const);
  expect(kindsIn(memoryMap(), present)).toBe(present);
});

test('neighbor goes along a strip and from one to the other', () => {
  const drawing = draw(1200);
  const [host, first] = drawing.strips;
  expect(neighbor(drawing, 'CUDA0:0', 'ArrowRight')?.key).toBe('CUDA0:1');
  expect(neighbor(drawing, 'CUDA0:0', 'ArrowLeft')).toBeNull();
  expect(neighbor(drawing, 'CUDA0:1', 'End')).toBe(first?.blocks.at(-1));
  expect(neighbor(drawing, 'CUDA0:0', 'ArrowUp')?.device).toBe('Host');
  expect(neighbor(drawing, 'Host:0', 'ArrowUp')).toBeNull();
  // Past the end of a shorter strip: its last block
  expect(neighbor(drawing, first?.blocks.at(-1)?.key ?? '', 'ArrowUp')).toBe(host?.blocks.at(-1));
  expect(neighbor(drawing, 'CUDA0:0', 'a')).toBeNull();
});

test('tensorRuns keeps the order of the buffer and joins only the small neighbors', () => {
  const tensor = (name: string, offset: number, bytes: number): MemoryTensor => ({
    name,
    kind: 'ffn',
    type: 'F32',
    shape: [1],
    device: 'CUDA0',
    offset,
    bytes,
  });
  const runs = tensorRuns([tensor('d', 902, 98), tensor('a', 0, 900), tensor('b', 900, 1), tensor('c', 901, 1)], 100);
  expect(runs.map((r) => r.tensors.map((t) => t.name))).toEqual([['a'], ['b', 'c'], ['d']]);
  expect(total(runs)).toBe(1000);
  expect(runs.map((r) => r.left)).toEqual([0, 90, 90.2]);
  expect(tensorRuns([], 100)).toEqual([]);
});
