import { type DryRun, type LaunchLayout, MiB, type ModelPlacement, type PlacementBuffer } from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, String as Str } from 'effect';
import { describe, expect, test } from 'vitest';
import type { ModelInfo } from '../models/gguf.ts';
import { fakeModel } from '../testing/tuning.ts';
import { weightKind } from './kinds.ts';
import { type LayoutInput, memoryLayout } from './layout.ts';

/** 8 layers of 100 MiB of attention and 300 MiB of experts, 300 MiB of embeddings, 301 MiB of output. */
const FAKE = fakeModel({ layers: 8, experts: 8 });
/** Its tensors with a shape that `-sm tensor` can cut in thirds. */
const MODEL: ModelInfo = { ...FAKE, tensors: Arr.map(FAKE.tensors, (t) => ({ ...t, shape: [3072, 3072] })) };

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

const NOTHING: LaunchLayout = { devices: [], rules: [], ctx: null };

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
    const launch = { devices: ['CUDA1', 'CUDA0'], rules: [], ctx: null };
    const byLog = layoutOf({ buffers, launch });
    expect(layersOn(byLog, 'CUDA1', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
    // Without a log, -dev says the order.
    const byArgs = layoutOf({ buffers, args: ['-dev', 'CUDA1,CUDA0'] });
    expect(layersOn(byArgs, 'CUDA1', 'attention')).toStrictEqual([0, 1, 2, 3, 4]);
  });

  test('sets apart what -ot, --n-cpu-moe and --fit move away from its layer', () => {
    const layout = layoutOf({
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA_Host', 600), buffer('CUDA0', 1200), buffer('CUDA1', 1701)],
      args: ['-ncmoe', '2', '-ot', 'blk\\.2\\.ffn_up_exps=CUDA1'],
      launch: { ctx: null, devices: ['CUDA0', 'CUDA1'], rules: [{ pattern: 'blk\\.4\\.ffn_down.*', device: 'CUDA1' }] },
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

  test('the rules apply in the order they are given, and a repeated one adds up', () => {
    const buffers = (host: number, cuda1: number) => [
      buffer('CPU_Mapped', host),
      buffer('CUDA0', 1101),
      buffer('CUDA1', cuda1),
    ];
    const ramFirst = layoutOf({ buffers: buffers(900, 1800), args: ['-ncmoe', '2', '-ot', '_exps=CUDA1'] });
    expect(layersOn(ramFirst, 'Host', 'experts')).toStrictEqual([0, 1]);
    expect(layersOn(ramFirst, 'CUDA1', 'experts')).toStrictEqual([2, 3, 4, 5, 6, 7]);
    const cardFirst = layoutOf({ buffers: buffers(300, 2400), args: ['-ot', '_exps=CUDA1', '-ncmoe', '2'] });
    expect(layersOn(cardFirst, 'CUDA1', 'experts')).toHaveLength(8);
    const twice = layoutOf({
      buffers: [buffer('CPU_Mapped', 1800), buffer('CUDA0', 2001)],
      args: ['-ncmoe', '5', '-ncmoe', '2'],
    });
    expect(layersOn(twice, 'Host', 'experts')).toStrictEqual([0, 1, 2, 3, 4]);
    for (const layout of [ramFirst, cardFirst, twice])
      expect(Arr.filter(gaps(layout), ([, gap]) => gap !== 0)).toStrictEqual([]);
  });

  test('shares the cache at the context llama-server opened, and as --swa-full sizes it', () => {
    // Every other layer has a window of 1,024 tokens; the file has a context of 32,768.
    const model: ModelInfo = {
      ...MODEL,
      contextLength: 32_768,
      slidingWindow: 1024,
      swaLayers: Arr.makeBy(8, (i) => i % 2 === 0),
    };
    const shares = (args: ReadonlyArray<string>, ctx: number | null) => {
      const buffers = [buffer('CPU_Mapped', 300), { ...buffer('CUDA0', 3501), kvBytes: 100 * MiB }];
      const layout = layoutOf({ model, buffers, args, launch: { ...NOTHING, ctx } });
      const kv = Arr.flatMap(layout.map.devices, (d) =>
        Arr.flatMap(d.groups, (g) => (g.kind === 'kv' ? [g.bytes] : [])),
      );
      return Num.round((kv[1] ?? 0) / (kv[0] ?? 1), 3);
    };
    // The window of the 4 slots and a micro-batch: 4,608 cells.
    expect(shares([], null)).toBe(Num.round(32_768 / 4608, 3));
    expect(shares([], 16_384)).toBe(Num.round(16_384 / 4608, 3));
    expect(shares(['-c', '32768'], 16_384)).toBe(Num.round(16_384 / 4608, 3));
    expect(shares(['--swa-full'], 16_384)).toBe(1);
  });

  test('no rule moves a table read on demand', () => {
    const table = { name: 'per_layer_token_embd.weight', bytes: 5 * 1024 * MiB, dtype: 0, shape: [1], offset: 0 };
    const model: ModelInfo = { ...MODEL, arch: 'qwen4exp', tensors: [table, ...MODEL.tensors] };
    const layout = layoutOf({ model, buffers: [buffer('CUDA0', 3801)], args: ['-ot', 'token_embd=CUDA0'] });
    expect(layersOn(layout, 'Host', 'on-demand')).toStrictEqual([null]);
    expect(layersOn(layout, 'CUDA0', 'embedding')).toStrictEqual([null]);
    expect(layersOn(layout, 'CUDA0', 'attention')).toHaveLength(8);
    expect(gaps(layout)[1]).toStrictEqual(['CUDA0', 0]);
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

  test('no copy for such a model with a rule on its embeddings, which holds for its output too, or without a card', () => {
    const tied: ModelInfo = { ...MODEL, tensors: Arr.filter(MODEL.tensors, (t) => t.name !== 'output.weight') };
    const onCard = layoutOf({ model: tied, buffers: [buffer('CUDA0', 3501)], args: ['-ot', 'token_embd=CUDA0'] });
    const inRam = layoutOf({
      model: tied,
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3201)],
      args: ['-ot', 'token_embd=CPU'],
    });
    const noCard = layoutOf({ model: tied, buffers: [buffer('CPU_Mapped', 3501)] });
    for (const layout of [onCard, inRam, noCard]) {
      expect(Arr.filter(gaps(layout), ([, gap]) => gap !== 0)).toStrictEqual([]);
      expect(Arr.filter(layout.tensors, ({ tensor }) => tensor.name === 'token_embd.weight')).toHaveLength(1);
    }
  });

  test('sizes the caches with the micro-batch, the context and the slots of the command, `=` form too', () => {
    const swaLayers = Arr.makeBy(8, (i) => i % 2 === 0);
    const model: ModelInfo = { ...MODEL, slidingWindow: 1024, swaLayers };
    /** The cache of a sliding-window layer over that of a full one. */
    const ratio = (...args: ReadonlyArray<string>) => {
      const buffers = [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501, { kvBytes: 64 * MiB })];
      const { map } = layoutOf({ model, buffers, args });
      const [swa, full] = Arr.flatMap(map.devices, (d) =>
        Arr.flatMap(d.groups, (g) => (g.kind === 'kv' ? [g.bytes] : [])),
      );
      return (swa ?? 0) / (full ?? 1);
    };
    expect(ratio('-c', '8192', '-np', '1', '-ub', '1024')).toBe(0.25);
    expect(ratio('-c', '8192', '-np', '1', '-ub', '3072')).toBe(0.5);
    expect(ratio('--ctx-size=16384', '--parallel=3', '--ubatch-size=1024')).toBe(0.25);
  });

  test('the last flag says where the caches are', () => {
    const buffers = [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501, { kvBytes: MiB })];
    const layout = layoutOf({ buffers, args: ['-nkvo', '-kvo'] });
    expect(layersOn(layout, 'CUDA0', 'kv')).toHaveLength(8);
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

  test('the projection of the per-layer embeddings is with the first layer, not with the output', () => {
    // Gemma 4: 26 MiB that its name does not tie to a layer.
    const proj = { name: 'per_layer_model_proj.weight', bytes: 26 * MiB, dtype: 0, shape: [1], offset: 0 };
    const model: ModelInfo = { ...MODEL, tensors: [...MODEL.tensors, proj] };
    const layout = layoutOf({
      model,
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 1626), buffer('CUDA1', 1901)],
    });
    expect(Arr.filter(gaps(layout), ([, gap]) => gap !== 0)).toStrictEqual([]);
    expect(layersOn(layout, 'CUDA0', 'embedding')).toStrictEqual([null]);
    expect(Arr.take(layout.map.steps, 3)).toStrictEqual([
      { device: 'Host', layer: null, kind: 'embedding' },
      { device: 'CUDA0', layer: null, kind: 'embedding' },
      { device: 'CUDA0', layer: 0, kind: 'attention' },
    ]);
    // Without a layer on the cards, it stays in RAM with the first one.
    const partly = layoutOf({ model, offloaded: 5, buffers: [buffer('CPU_Mapped', 1926), buffer('CUDA0', 1901)] });
    expect(Arr.filter(gaps(partly), ([, gap]) => gap !== 0)).toStrictEqual([]);
  });

  test('a layer that reads the cache of another one has none', () => {
    const model: ModelInfo = { ...MODEL, sharedKvLayers: Arr.makeBy(8, (i) => i >= 6) };
    const layout = layoutOf({
      model,
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501, { kvBytes: 60 * MiB })],
    });
    const caches = Arr.flatMap(layout.map.devices, (d) => Arr.filter(d.groups, (g) => g.kind === 'kv'));
    expect(Arr.map(caches, (g) => [g.layer, g.bytes / MiB])).toStrictEqual(Arr.makeBy(6, (i) => [i, 10]));
    expect(Arr.filter(layout.map.steps, (s) => s.kind === 'kv')).toHaveLength(6);
  });

  describe('-sm tensor', () => {
    /** Layers of 100 MiB of attention in two groups of heads and 300 of experts; an output of 300, its norm of 1. */
    const split: ModelInfo = { ...MODEL, headCountKv: Arr.replicate(2, 8), swaLayers: Arr.replicate(false, 8) };
    /** Two cards, twice as much on the first (`-ts 2,1`): only the size of its part, the largest, is a real one. */
    const cards = (largest: number, kvMib = 0) => [
      buffer('CPU_Mapped', 300),
      buffer('CUDA0', largest, { estimated: true, kvBytes: kvMib * MiB }),
      buffer('CUDA1', largest / 2, { estimated: true, kvBytes: (kvMib * MiB) / 2 }),
    ];
    const sizes = (layout: Layout) => Arr.map(layout.map.devices, (d) => Num.round(d.buffer.modelBytes / MiB, 2));
    const args = ['-sm', 'tensor'];

    test('every card has its share of each layer and a copy of the norms', () => {
      // CUDA0: 2/3 of the experts and of the output, 1 or 2 of the 2 groups of heads of each layer in turn, the norm.
      const layout = layoutOf({ model: split, buffers: cards(1600 + 600 + 200 + 1), args });
      expect(layout.map.estimated).toBe(true);
      expect(gaps(layout)).toStrictEqual([
        ['Host', 0],
        ['CUDA0', 0],
        ['CUDA1', 0],
      ]);
      expect(layersOn(layout, 'CUDA1', 'experts')).toHaveLength(8);
      const norms = Arr.filter(layout.tensors, ({ tensor }) => tensor.name === 'output_norm.weight');
      expect(Arr.map(norms, ({ tensor }) => [tensor.device, tensor.bytes / MiB])).toStrictEqual([
        ['CUDA0', 1],
        ['CUDA1', 1],
      ]);
    });

    test('the size of the other cards is what is found for them, off by the same gap', () => {
      const exact = sizes(layoutOf({ model: split, buffers: cards(2401), args }));
      const off = layoutOf({ model: split, buffers: cards(2411), args });
      expect(sizes(off)).toStrictEqual(Arr.map(exact, (n, i) => (i === 0 ? n : n + 10)));
      expect(gaps(off)).toStrictEqual([
        ['Host', 0],
        ['CUDA0', 10],
        ['CUDA1', 10],
      ]);
    });

    test('a model without an output of its own has its embeddings whole on every card', () => {
      const model = { ...split, tensors: Arr.filter(split.tensors, (t) => t.name !== 'output.weight') };
      const layout = layoutOf({ model, buffers: cards(1600 + 600 + 1 + 300), args });
      const copies = Arr.flatMap(layout.tensors, ({ tensor }) =>
        tensor.name === 'token_embd.weight' ? [[tensor.device, tensor.bytes / MiB]] : [],
      );
      expect(copies).toStrictEqual([
        ['Host', 300],
        ['CUDA0', 300],
        ['CUDA1', 300],
      ]);
    });

    test('keeps the layers of an MTP head when the largest part is closer with them', () => {
      const model = { ...split, nextnLayers: 1 };
      expect(layoutOf({ model, buffers: cards(2401), args }).map.layers).toBe(8);
      expect(layoutOf({ model, buffers: cards(2401 - 300), args }).map.layers).toBe(7);
    });

    test('a cache is on the cards that hold the heads of its layer, and a token goes through them', () => {
      const { map } = layoutOf({ model: split, buffers: cards(2401, 16), args });
      const kv = (device: string) =>
        Arr.flatMap(map.devices, (d) =>
          d.buffer.device === device ? Arr.filter(d.groups, (g) => g.kind === 'kv') : [],
        );
      const attention = Arr.map(['CUDA0', 'CUDA1'], (device) =>
        Arr.flatMap(map.devices, (d) =>
          d.buffer.device === device ? Arr.flatMap(d.groups, (g) => (g.kind === 'attention' ? [g.layer] : [])) : [],
        ),
      );
      expect(Arr.map(['CUDA0', 'CUDA1'], (device) => Arr.map(kv(device), (g) => g.layer))).toStrictEqual(attention);
      expect(Num.round(Num.sumAll(Arr.map(kv('CUDA0'), (g) => g.bytes)) / MiB, 2)).toBe(16);
      const cardsOf = (kind: string) =>
        Arr.flatMap(map.steps, (s) => (s.layer === 3 && s.kind === kind ? [s.device] : []));
      expect(cardsOf('experts')).toStrictEqual(['CUDA0', 'CUDA1']);
      expect(cardsOf('kv')).toStrictEqual(cardsOf('attention'));
    });
  });

  test('-sm row: only the weights are split, a cache stays on the card of its layer', () => {
    const buffers = [
      buffer('CPU_Mapped', 300),
      buffer('CUDA0', 2334, { kvBytes: 5 * MiB }),
      buffer('CUDA1', 1167, { kvBytes: 3 * MiB }),
    ];
    const layout = layoutOf({ buffers, args: ['-sm', 'row'] });
    expect(layersOn(layout, 'CUDA0', 'attention')).toHaveLength(8);
    const [first, second] = [layersOn(layout, 'CUDA0', 'kv'), layersOn(layout, 'CUDA1', 'kv')];
    expect([...first, ...second]).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(second.length).toBeGreaterThan(0);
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

  // The four loads were checked with llama-server on a small model, without a card.
  test.each([
    { load: 'Q4_0', args: [], repacked: true },
    { load: 'Q4_0', args: ['-ot', 'token_embd=CPU'], repacked: true },
    { load: 'Q4_0', args: ['--no-repack'], repacked: false },
    { load: 'Q5_0', args: [], repacked: false },
  ])('tied embeddings in RAM, $load $args: a copy when the output is repacked ($repacked)', ({ args, repacked }) => {
    const tied: ModelInfo = { ...MODEL, tensors: Arr.filter(MODEL.tensors, (t) => t.name !== 'output.weight') };
    const buffers = repacked ? [buffer('CPU_Mapped', 301), buffer('CPU_REPACK', 3500)] : [buffer('CPU_Mapped', 3501)];
    const layout = layoutOf({ model: tied, buffers, args });
    expect(gaps(layout)).toStrictEqual([['Host', 0]]);
    const kinds = Arr.flatMap(layout.tensors, ({ tensor }) =>
      tensor.name === 'token_embd.weight' ? [tensor.kind] : [],
    );
    expect(kinds).toStrictEqual(repacked ? ['embedding', 'output'] : ['embedding']);
    expect(layout.map.steps.at(-1)).toStrictEqual({ device: 'Host', layer: null, kind: 'output' });
  });

  test('leaves the MTP head out, unless the buffer is large enough to hold it', () => {
    const without = layoutOf({ model, dryRun, buffers: usual });
    expect(gaps(without)[1]).toStrictEqual(['CUDA0', 0]);
    expect(without.map).toMatchObject({ layers: 7, source: 'dry-run' });
    const loaded = layoutOf({ model, dryRun, buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501)] });
    expect(gaps(loaded)[1]).toStrictEqual(['CUDA0', 0]);
    expect(loaded.map.layers).toBe(8);
  });

  test('a loaded MTP head has a cache of its own, as large as that of a layer', () => {
    // As in `llama-server-load-mtp.txt`: 252 MiB for the head, and for each attention layer.
    const buffers = [buffer('CPU_Mapped', 300), buffer('CUDA0', 3501, { kvBytes: 8 * 252 * MiB })];
    for (const layout of [layoutOf({ model, dryRun, buffers }), layoutOf({ model, buffers })]) {
      const caches = Arr.flatMap(layout.map.devices, (d) => Arr.filter(d.groups, (g) => g.kind === 'kv'));
      expect(Arr.map(caches, (g) => [g.layer, g.bytes / MiB])).toStrictEqual(Arr.makeBy(8, (i) => [i, 252]));
    }
    const without = layoutOf({ model, dryRun, buffers: usual });
    expect(layersOn(without, 'CUDA0', 'kv')).toStrictEqual([0, 1, 2, 3, 4, 5, 6]);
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

  test('the copy of tied embeddings is created with the outputs, before the layers', () => {
    const tied: ModelInfo = { ...model, tensors: Arr.filter(MODEL.tensors, (t) => t.name !== 'output.weight') };
    const { tensors, map } = layoutOf({
      model: tied,
      dryRun: Option.map(dryRun, (dry) => ({
        ...dry,
        uses: ['token_embd.weight', 'blk.0.attn_q.weight', 'token_embd.weight'],
      })),
      buffers: [buffer('CPU_Mapped', 300), buffer('CUDA0', 3101)],
    });
    const onCard = Arr.flatMap(tensors, ({ tensor }) => (tensor.device === 'CUDA0' ? [tensor] : []));
    expect(Arr.map(Arr.take(onCard, 3), (t) => [t.name, t.kind, t.offset / MiB])).toStrictEqual([
      ['output_norm.weight', 'output', 0],
      ['token_embd.weight', 'output', 1],
      ['blk.0.attn_q.weight', 'attention', 301],
    ]);
    expect(map.steps).toStrictEqual([
      { device: 'Host', layer: null, kind: 'embedding' },
      { device: 'CUDA0', layer: 0, kind: 'attention' },
      { device: 'CUDA0', layer: null, kind: 'output' },
    ]);
  });

  test('goes through every card that holds a part of a tensor', () => {
    const buffers = [
      buffer('CPU_Mapped', 300),
      buffer('CUDA0', 2000, { estimated: true, kvBytes: MiB }),
      buffer('CUDA1', 1101, { estimated: true, kvBytes: MiB }),
    ];
    const { map } = layoutOf({ model, dryRun, buffers, args: ['-sm', 'tensor'] });
    expect(Arr.map(map.steps, (s) => `${s.device} ${s.layer} ${s.kind}`)).toStrictEqual([
      'Host null embedding',
      'CUDA0 0 attention',
      'CUDA1 0 attention',
      'CUDA0 0 kv',
      'CUDA1 0 kv',
      'CUDA0 0 experts',
      'CUDA1 0 experts',
      'CUDA0 null output',
      'CUDA1 null output',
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
  expect(kinds(['per_layer_model_proj.weight', 'per_layer_proj_norm.weight'])).toStrictEqual([
    'embedding',
    'embedding',
  ]);
  expect(kinds(['output.weight', 'output_norm.weight', 'output_hc_up.weight'])).toStrictEqual(
    Arr.replicate('output', 3),
  );
  expect(
    kinds(['blk.1.attn_q.weight', 'blk.1.indexer.k_proj.weight', 'blk.1.indexer_compressor_kv.weight']),
  ).toStrictEqual(Arr.replicate('attention', 3));
  expect(kinds(['blk.0.attn_qkv_gate.weight', 'blk.0.ssm_out.weight'])).toStrictEqual(['ssm', 'ssm']);
  expect(kinds(['blk.0.ffn_down_exps.weight', 'blk.0.ffn_gate_up_exps.weight'])).toStrictEqual(['experts', 'experts']);
  expect(kinds(['blk.0.ffn_down_shexp.weight', 'blk.0.ffn_gate_inp.weight'])).toStrictEqual(['ffn', 'ffn']);
  expect(kinds(['blk.0.attn_norm.weight', 'blk.0.hc_attn_up.weight', 'blk.1.ple_key.weight'])).toStrictEqual(
    Arr.replicate('norm', 3),
  );
});
