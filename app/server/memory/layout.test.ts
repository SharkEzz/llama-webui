import { type DryRun, type LaunchLayout, MiB, type ModelPlacement, type PlacementBuffer } from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, String as Str } from 'effect';
import { describe, expect, test } from 'vitest';
import type { ModelInfo } from '../models/gguf.ts';
import { fakeModel } from '../testing/tuning.ts';
import { weightKind } from './kinds.ts';
import { type LayoutInput, memoryLayout } from './layout.ts';

/** 8 layers of 100 MiB of attention and 300 MiB of experts, 300 MiB of embeddings, 301 MiB of output. */
const MODEL = fakeModel({ layers: 8, experts: 8 });

const buffer = (device: string, modelMib: number, more: Partial<PlacementBuffer> = {}): PlacementBuffer => ({
  device,
  busId: null,
  modelBytes: modelMib * MiB,
  kvBytes: 0,
  computeBytes: 0,
  ...more,
});

const placed = (
  buffers: ReadonlyArray<PlacementBuffer>,
  layers: ModelPlacement['layers'] = { offloaded: 9, total: 9 },
): ModelPlacement => ({ launchSeq: 0, layers, buffers });

const NOTHING: LaunchLayout = { devices: [], rules: [] };

const layoutOf = (
  options: Partial<LayoutInput> & { readonly buffers: ReadonlyArray<PlacementBuffer>; readonly offloaded?: number },
) => {
  const { buffers, offloaded = 9, ...more } = options;
  return Option.getOrThrow(
    memoryLayout({
      model: MODEL,
      args: ['-c', '4096'],
      placement: placed(buffers, { offloaded, total: 9 }),
      launch: NOTHING,
      dryRun: Option.none(),
      ...more,
    }),
  );
};

type Layout = ReturnType<typeof layoutOf>;

const gaps = (layout: Layout) =>
  Arr.map(layout.map.devices, (d) => [d.buffer.device, Num.round(d.gapBytes / MiB, 2) + 0] as const);
/** The layers that have a group of `kind` on `device`. */
const layersOn = (layout: Layout, device: string, kind: string) =>
  Arr.flatMap(layout.map.devices, (d) =>
    d.buffer.device === device ? Arr.flatMap(d.groups, (g) => (g.kind === kind ? [g.layer] : [])) : [],
  );

describe('memoryLayout', () => {
  test('finds the split again from the sizes of the buffers alone', () => {
    const layout = layoutOf({ buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 2000), buffer('CUDA1', 1501)] });
    expect(gaps(layout)).toStrictEqual([
      ['Host', 0],
      ['CUDA0', 0],
      ['CUDA1', 0],
    ]);
    expect(layersOn(layout, 'CUDA0', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
    expect(layersOn(layout, 'CUDA1', 'experts')).toStrictEqual([5, 6, 7]);
    expect(layersOn(layout, 'CUDA1', 'output')).toStrictEqual([null]);
    expect(layout.map).toMatchObject({ model: 'fake', layers: 8, source: 'computed', estimated: false });
  });

  test('follows the order of the split, not that of the names', () => {
    const buffers = [buffer('CPU_Mapped', 300), buffer('CUDA0', 1501), buffer('CUDA1', 2000)];
    const launch = { devices: ['CUDA1', 'CUDA0'], rules: [] };
    const byLog = layoutOf({ buffers, launch });
    expect(layersOn(byLog, 'CUDA1', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
    // An external server has no log: its -dev says the order.
    const byArgs = layoutOf({ buffers, args: ['-dev', 'CUDA1,CUDA0'] });
    expect(layersOn(byArgs, 'CUDA1', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
  });

  test('sets apart what -ot, --n-cpu-moe and --fit move away from its layer', () => {
    const layout = layoutOf({
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA_Host', 600), buffer('CUDA0', 1200), buffer('CUDA1', 1701)],
      args: ['-ncmoe', '2', '-ot', 'blk\\.2\\.ffn_up_exps=CUDA1'],
      launch: { devices: ['CUDA0', 'CUDA1'], rules: [{ pattern: 'blk\\.4\\.ffn_down.*', device: 'CUDA1' }] },
    });
    expect(gaps(layout)).toStrictEqual([
      ['Host', 0],
      ['CUDA0', 0],
      ['CUDA1', 0],
    ]);
    expect(layersOn(layout, 'Host', 'experts')).toStrictEqual([0, 1]);
    expect(layersOn(layout, 'CUDA0', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
    expect(layersOn(layout, 'CUDA1', 'experts')).toStrictEqual([2, 4, 5, 6, 7]);
  });

  test('keeps the first layers in RAM when they are not all offloaded, and --cpu-moe every expert', () => {
    const partial = layoutOf({ buffers: [buffer('CPU_Mapped', 1500), buffer('CUDA0', 2301)], offloaded: 6 });
    expect(layersOn(partial, 'Host', 'attention')).toStrictEqual([0, 1, 2]);
    expect(gaps(partial)).toStrictEqual([
      ['Host', 0],
      ['CUDA0', 0],
    ]);
    const experts = layoutOf({ buffers: [buffer('CPU_Mapped', 2700), buffer('CUDA0', 1101)], args: ['--cpu-moe'] });
    expect(layersOn(experts, 'Host', 'experts')).toHaveLength(8);
    expect(layersOn(experts, 'CUDA0', 'experts')).toStrictEqual([]);
  });

  test('tells the bytes no tensor explains, and those that are missing', () => {
    const layout = layoutOf({ buffers: [buffer('CUDA0', 3551), buffer('CPU_Mapped', 280)] });
    expect(gaps(layout)).toStrictEqual([
      ['Host', -20],
      ['CUDA0', 50],
    ]);
  });

  test('gives the output of a model that ties it to its embeddings a copy on the card', () => {
    const tied: ModelInfo = { ...MODEL, tensors: Arr.filter(MODEL.tensors, (t) => t.name !== 'output.weight') };
    const layout = layoutOf({ model: tied, buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501)] });
    expect(gaps(layout)).toStrictEqual([
      ['Host', 0],
      ['CUDA0', 0],
    ]);
  });

  test('shares the real cache of a device between its layers, by what each one needs', () => {
    const recurrentLayers = Arr.makeBy(8, (i) => i % 4 !== 3);
    const model: ModelInfo = { ...MODEL, recurrent: true, recurrentLayers, ssmStateBytesPerSeq: 6 * MiB };
    const buffers = [
      buffer('CPU_Mapped', 300),
      buffer('CUDA0', 1600, { kvBytes: 44 * MiB }),
      buffer('CUDA1', 1901, { kvBytes: 22 * MiB }),
    ];
    const { map } = layoutOf({ model, buffers });
    const caches = Arr.map(map.devices, (d) =>
      Arr.flatMap(d.groups, (g) =>
        g.kind === 'kv' || g.kind === 'state' ? [[g.layer, g.kind, Num.round(g.bytes / MiB, 2)] as const] : [],
      ),
    );
    // One attention layer (4 heads x 128 x 2 types x f16 x 4096 cells: 8 MiB), and 4 slots of a 1 MiB state.
    expect(caches).toStrictEqual([
      [],
      [
        [0, 'state', 8.8],
        [1, 'state', 8.8],
        [2, 'state', 8.8],
        [3, 'kv', 17.6],
      ],
      [
        [4, 'state', 4.4],
        [5, 'state', 4.4],
        [6, 'state', 4.4],
        [7, 'kv', 8.8],
      ],
    ]);
    const inRam = layoutOf({
      model,
      buffers: [buffer('CPU', 300, { kvBytes: MiB }), buffer('CUDA0', 3501)],
      args: ['-nkvo'],
    });
    expect(layersOn(inRam, 'Host', 'kv')).toStrictEqual([3, 7]);
  });

  test('-sm tensor: every card holds its share of each layer, as an estimate', () => {
    const layout = layoutOf({
      buffers: [
        buffer('CPU_Mapped', 300),
        buffer('CUDA0', 2334, { estimated: true }),
        buffer('CUDA1', 1167, { estimated: true }),
      ],
      args: ['-sm', 'tensor'],
    });
    expect(layout.map.estimated).toBe(true);
    expect(layersOn(layout, 'CUDA1', 'attention')).toHaveLength(8);
    expect(gaps(layout)).toStrictEqual([
      ['Host', 0],
      ['CUDA0', 0],
      ['CUDA1', 0],
    ]);
  });

  test('has no map without the size of a buffer', () => {
    const input = { model: MODEL, args: [], launch: NOTHING, dryRun: Option.none() };
    expect(Option.isNone(memoryLayout({ ...input, placement: placed([]) }))).toBe(true);
  });
});

describe('memoryLayout with a dry run', () => {
  /** Layer 7 is an MTP head, which the dry run leaves out. */
  const model: ModelInfo = { ...MODEL, nextnLayers: 1 };
  const names = Arr.map(MODEL.tensors, (t) => t.name);
  const dryRun = Option.some<DryRun>({
    // llama.cpp creates the output before the layers, and looks for a tensor the file does not have.
    tensors: Arr.dedupe(['token_embd.weight', 'output.weight', 'output_norm.weight', 'rope_freqs.weight', ...names]),
    unused: Arr.filter(names, Str.startsWith('blk.7.')),
    caches: Arr.makeBy(7, (layer) => ({ layer, kind: 'kv' })),
    uses: Str.split(
      'token_embd.weight blk.0.attn_q.weight cache_k_l0 cache_v_l0 blk.0.ffn_gate_exps. blk.0.ffn_down_exps. ple_embd output_norm.weight output.weight',
      ' ',
    ),
  });
  const usual = [buffer('CPU_Mapped', 300), buffer('CUDA0', 3101, { kvBytes: MiB })];

  test('leaves the MTP head out, unless the buffer is large enough to hold it', () => {
    const without = layoutOf({ model, dryRun, buffers: usual });
    expect(gaps(without)[1]).toStrictEqual(['CUDA0', 0]);
    expect(without.map).toMatchObject({ layers: 7, source: 'dry-run' });
    const loaded = layoutOf({ model, dryRun, buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501)] });
    expect(gaps(loaded)[1]).toStrictEqual(['CUDA0', 0]);
    expect(loaded.map.layers).toBe(8);
  });

  test('lists the tensors as they were created, one after the other in their buffer', () => {
    const { tensors } = layoutOf({ model, dryRun, buffers: usual });
    const onCard = Arr.flatMap(tensors, ({ tensor }) => (tensor.device === 'CUDA0' ? [tensor] : []));
    expect(Arr.map(Arr.take(onCard, 3), (t) => [t.name, t.offset / MiB])).toStrictEqual([
      ['output.weight', 0],
      ['output_norm.weight', 300],
      ['blk.0.attn_q.weight', 301],
    ]);
  });

  test('goes through the groups in the order of the graph', () => {
    const { map } = layoutOf({ model, dryRun, buffers: usual });
    expect(map.steps).toStrictEqual([
      { device: 'Host', layer: null, kind: 'embedding' },
      { device: 'CUDA0', layer: 0, kind: 'attention' },
      { device: 'CUDA0', layer: 0, kind: 'kv' },
      { device: 'CUDA0', layer: 0, kind: 'experts' },
      { device: 'CUDA0', layer: null, kind: 'output' },
    ]);
  });

  test('without one, goes through the layers in turn', () => {
    const { map } = layoutOf({ model, buffers: usual });
    expect(map.steps).toHaveLength(2 + 7 * 3);
    expect(map.steps.at(-1)).toStrictEqual({ device: 'CUDA0', layer: null, kind: 'output' });
  });
});

test('weightKind sorts the tensors of real models by role', () => {
  const recurrentLayers = [true, false];
  const kinds = (names: ReadonlyArray<string>) =>
    Arr.map(names, (name) => weightKind({ model: { ...MODEL, recurrentLayers }, name }));
  expect(kinds(['token_embd.weight', 'per_layer_token_embd.weight'])).toStrictEqual(['embedding', 'embedding']);
  expect(kinds(['output.weight', 'output_norm.weight', 'output_hc_up.weight'])).toStrictEqual(
    Arr.replicate('output', 3),
  );
  expect(kinds(['blk.1.attn_q.weight', 'blk.1.indexer.k_proj.weight'])).toStrictEqual(['attention', 'attention']);
  expect(kinds(['blk.0.attn_qkv_gate.weight', 'blk.0.ssm_out.weight'])).toStrictEqual(['ssm', 'ssm']);
  expect(kinds(['blk.0.ffn_down_exps.weight', 'blk.0.ffn_gate_up_exps.weight'])).toStrictEqual(['experts', 'experts']);
  expect(kinds(['blk.0.ffn_down_shexp.weight', 'blk.0.ffn_gate_inp.weight'])).toStrictEqual(['ffn', 'ffn']);
  expect(kinds(['blk.0.attn_norm.weight', 'blk.0.hc_attn_up.weight', 'blk.1.ple_key.weight'])).toStrictEqual(
    Arr.replicate('norm', 3),
  );
});
