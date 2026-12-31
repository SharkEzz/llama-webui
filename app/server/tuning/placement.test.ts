import { assert, describe, it } from '@effect/vitest';
import { deviceRole } from '@llama-webui/shared';
import { Array as Arr, Option, String as Str } from 'effect';
import { fakeModel, hw3 } from '../testing/tuning.ts';
import { cardComputeBytes, hostComputeBytes, SERVER_SLOTS } from './memory.ts';
import { fitOf, lazyModeOf, measurePlacement, type PlacementInput } from './placement.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const MOE = { layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB };
const moe = fakeModel(MOE);
const input = (o: Partial<PlacementInput>): PlacementInput => ({
  model: moe,
  devices: hw3().devices,
  params: {},
  ctx: 8192,
  kv: { k: 'f16', v: 'f16' },
  ub: 512,
  mmprojBytes: 0,
  draftBytes: 0,
  ramAvailableBytes: 55 * GiB,
  ...o,
});

/** The sizing of `input`'s compute buffers, without a pipeline. */
const single = { ctx: 8192, kv: { k: 'f16', v: 'f16' }, ub: 512, slots: SERVER_SLOTS, outputs: SERVER_SLOTS } as const;
const flash = { ...single, flash: true, fused: true, copies: 1 };

describe('deviceRole', () => {
  it('skips the Vulkan copies of the CUDA cards and the iGPU', () => {
    const all = hw3().devices;
    assert.deepStrictEqual(
      Arr.map(all, (d) => deviceRole(d, all)),
      ['gpu', 'gpu', 'integrated', 'duplicate', 'duplicate', 'gpu', 'host'],
    );
  });

  it('treats the ROCm iGPU as integrated and the Vulkan copy of a ROCm card as a duplicate (#22)', () => {
    const dev = (id: string, name: string, totalMib: number) => ({
      id,
      name,
      totalMib,
      freeMib: totalMib,
      backend: Str.replace(/\d+$/, '')(id),
    });
    // llama.cpp b12211 built with CUDA, HIP and Vulkan on the user's machine.
    const all = [
      dev('ZenDNN', 'ZenDNN: AMD optimized primitives backend for GGML (optimized for AMD CPUs)', 0),
      dev('CUDA0', 'NVIDIA GeForce RTX 5070 Ti', 15901),
      dev('CUDA1', 'NVIDIA GeForce RTX 5060 Ti', 15909),
      dev('ROCm0', 'AMD Radeon RX 9070 XT', 16304),
      dev('ROCm1', 'AMD Radeon Graphics', 31335),
      dev('Vulkan0', 'AMD Radeon RX 9070 XT (RADV GFX1201)', 16304),
      dev('Vulkan1', 'Radeon 8060S Graphics (RADV GFX1151)', 98304),
    ];
    assert.deepStrictEqual(
      Arr.map(all, (d) => deviceRole(d, all)),
      ['host', 'gpu', 'gpu', 'gpu', 'integrated', 'duplicate', 'gpu'],
    );
  });

  it('an iGPU with a model number is one beside a card, and the GPU of a machine without', () => {
    const vulkan = (name: string) => ({ id: 'Vulkan0', name, totalMib: 32000, freeMib: 32000, backend: 'Vulkan' });
    const card = { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4070', totalMib: 12282, freeMib: 12000, backend: 'CUDA' };
    const roles = (name: string) => {
      const d = vulkan(name);
      return [deviceRole(d, [d]), deviceRole(d, [card, d])];
    };
    for (const igpu of [
      'Intel(R) UHD Graphics 770 (ADL-S GT1)',
      'Intel(R) Iris(R) Xe Graphics (TGL GT2)',
      'Intel(R) Arc(tm) Graphics (MTL)',
      'Intel(R) Arc(tm) 140V GPU (LNL)',
      'Intel(R) Arc(tm) B390 GPU (PTL)',
      'AMD Radeon 780M Graphics (RADV PHOENIX)',
      'AMD Radeon Vega 8 Graphics (RADV RAVEN)',
    ])
      assert.deepStrictEqual([igpu, ...roles(igpu)], [igpu, 'gpu', 'integrated']);
    for (const gpu of [
      'Intel(R) Arc(tm) A770 Graphics (DG2)',
      'Intel(R) Arc(tm) Pro B60 Graphics (BMG G21)',
      'Intel(R) Iris(R) Xe MAX Graphics (DG1)',
      'AMD Radeon RX 7600M XT (RADV NAVI33)',
      'AMD Radeon RX Vega 56 (RADV VEGA10)',
      'AMD Radeon 8060S Graphics (RADV GFX1151)',
    ])
      assert.deepStrictEqual([gpu, ...roles(gpu)], [gpu, 'gpu', 'gpu']);
  });
});

describe('measurePlacement', () => {
  it('-ncmoe moves the experts of the first N layers to RAM', () => {
    const m = measurePlacement(input({ params: { dev: ['CUDA0'], ngl: 'all', ncmoe: 8 } }));
    assert.strictEqual(m.cpuExpertsBytes, 8 * 300 * MiB);
    // experts, token_embd and the inputs of the graph
    assert.strictEqual(m.ram, 8 * 300 * MiB + 300 * MiB + hostComputeBytes(moe, { ...flash, gpu: true }));
    assert.deepStrictEqual([...m.vram.keys()], ['CUDA0']);
    const weightsOnGpu = 40 * 300 * MiB + 48 * 30 * MiB + 301 * MiB;
    assert.strictEqual(m.gpuWeights, weightsOnGpu);
    assert.isAbove(m.vram.get('CUDA0') ?? 0, weightsOnGpu);
  });

  it("the sliding window and the recurrent state are sized for llama-server's 4 slots and the run's micro-batch", () => {
    const base = fakeModel({ layers: 8 });
    const load = { first: true, output: true, copiedBytes: 0, cpuLayers: false };
    /** What the card holds besides its compute buffer. */
    const on = (model: typeof base, ub: number) =>
      (measurePlacement(input({ model, params: { dev: ['CUDA0'], ngl: 'all' }, ctx: 32768, ub })).vram.get('CUDA0') ??
        0) - cardComputeBytes(model, { ...flash, ctx: 32768, ub, ...load });
    const windowed = { ...base, slidingWindow: 2048, swaLayers: Arr.makeBy(8, () => true) };
    // 4 KV heads of 128 + 128 f16 elements: 2048 bytes a cell and a layer.
    assert.strictEqual(on(base, 512) - on(windowed, 512), 8 * 2048 * (32768 - (2048 * 4 + 512)));
    assert.strictEqual(on(base, 2048) - on(windowed, 2048), 8 * 2048 * (32768 - (2048 * 4 + 2048)));
    const stateful = { ...base, recurrent: true, ssmStateBytesPerSeq: 10 * MiB };
    assert.strictEqual(on(stateful, 512) - on(base, 512), 4 * 10 * MiB);
  });

  it('a per-layer embedding table over 4 GiB is read from disk on demand: in no VRAM, not in RAM, -ot or not', () => {
    const plain = input({ params: { dev: ['CUDA0', 'CUDA1'], ngl: 'all' } });
    const table = { ...plain, model: fakeModel({ ...MOE, arch: 'qwen4exp', perLayerEmbedBytes: 11 * GiB }) };
    const without = measurePlacement(plain);
    const lazy = measurePlacement(table);
    assert.deepStrictEqual([...lazy.vram], [...without.vram]);
    assert.strictEqual(lazy.ram, without.ram);
    assert.strictEqual(lazy.cpuWeights, without.cpuWeights);
    assert.strictEqual(lazy.gpuWeights, without.gpuWeights);
    // llama.cpp gives a lazy tensor its host buffer before it reads the -ot rules (which turn the pipeline off).
    const rule = { ot: ['per_layer_token_embd=CUDA1'] };
    const moved = measurePlacement({ ...table, params: { ...table.params, ...rule } });
    const ruled = measurePlacement({ ...plain, params: { ...plain.params, ...rule } });
    assert.deepStrictEqual([...moved.vram], [...ruled.vram]);
    assert.strictEqual(fitOf(table).verdict, fitOf(plain).verdict);
  });

  it('a per-layer embedding table of 4 GiB or less stays in RAM with token_embd, unless -ot moves it', () => {
    const plain = input({ params: { dev: ['CUDA0', 'CUDA1'], ngl: 'all' } });
    const table = { ...plain, model: fakeModel({ ...MOE, arch: 'qwen4exp', perLayerEmbedBytes: 4 * GiB }) };
    const without = measurePlacement(plain);
    const resident = measurePlacement(table);
    assert.deepStrictEqual([...resident.vram], [...without.vram]);
    assert.strictEqual(resident.ram, without.ram + 4 * GiB);
    assert.strictEqual(resident.cpuWeights, without.cpuWeights + 4 * GiB);
    const rule = { ot: ['per_layer_token_embd=CUDA1'] };
    const moved = measurePlacement({ ...table, params: { ...table.params, ...rule } });
    // The rule turns the pipeline off, with or without the table.
    const ruled = measurePlacement({ ...plain, params: { ...plain.params, ...rule } });
    assert.strictEqual(moved.ram, ruled.ram);
    assert.strictEqual(moved.vram.get('CUDA1'), (ruled.vram.get('CUDA1') ?? 0) + 4 * GiB);
  });

  it('--lazy-mode off keeps the table in RAM at any size, --lazy-mode on reads it on demand at any size', () => {
    const plain = input({ params: { dev: ['CUDA0', 'CUDA1'], ngl: 'all' } });
    const without = measurePlacement(plain);
    const large = { ...plain, model: fakeModel({ ...MOE, arch: 'qwen4exp', perLayerEmbedBytes: 11 * GiB }) };
    const off = measurePlacement({ ...large, lazy: 'off' });
    assert.deepStrictEqual([...off.vram], [...without.vram]);
    assert.strictEqual(off.ram, without.ram + 11 * GiB);
    // Not lazy: an -ot rule moves it like any other tensor.
    const rule = { ot: ['per_layer_token_embd=CUDA1'] };
    const moved = measurePlacement({ ...large, lazy: 'off', params: { ...large.params, ...rule } });
    const ruled = measurePlacement({ ...plain, params: { ...plain.params, ...rule } });
    assert.strictEqual(moved.vram.get('CUDA1'), (ruled.vram.get('CUDA1') ?? 0) + 11 * GiB);
    const small = { ...plain, model: fakeModel({ ...MOE, arch: 'qwen4exp', perLayerEmbedBytes: GiB }) };
    assert.strictEqual(measurePlacement({ ...small, lazy: 'on' }).ram, without.ram);
    assert.strictEqual(measurePlacement({ ...small, lazy: 'auto' }).ram, without.ram + GiB);
  });

  it('keeps the scale of a lazy Qwen table resident', () => {
    const model = fakeModel({ arch: 'qwen4exp', perLayerEmbedBytes: GiB });
    const scale = { name: 'per_layer_token_embd.scale', shape: [1], dtype: 0, offset: model.fileBytes, bytes: 4 };
    const plain = input({ model, lazy: 'on' });
    const scaled = { ...plain, model: { ...model, tensors: [...model.tensors, scale] } };
    assert.strictEqual(measurePlacement(scaled).ram, measurePlacement(plain).ram + 4);
  });

  it('keeps Gemma 3n embeddings resident and applies -ot even with lazy mode on', () => {
    const model = fakeModel({ arch: 'gemma3n', perLayerEmbedBytes: 11 * GiB });
    const plain = input({ params: { dev: ['CUDA0'] }, lazy: 'on', model });
    const without = measurePlacement({ ...plain, model: fakeModel({ arch: 'gemma3n' }) });
    assert.strictEqual(measurePlacement(plain).ram, without.ram + 11 * GiB);
    const moved = measurePlacement({ ...plain, params: { ...plain.params, ot: ['per_layer_token_embd=CUDA0'] } });
    assert.strictEqual(moved.vram.get('CUDA0'), (without.vram.get('CUDA0') ?? 0) + 11 * GiB);
  });

  it('lazyModeOf reads --lazy-mode and -lzm, the last one given, and nothing else', () => {
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['-c', '4096'])), null);
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['--lazy-mode', 'off'])), 'off');
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['--lazy_mode', 'off'])), 'off');
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['-lzm=on'])), 'on');
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['-lzm', 'off', '--lazy-mode', 'auto'])), 'auto');
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['--lazy-mode', 'sometimes'])), null);
    assert.deepStrictEqual(Option.getOrNull(lazyModeOf(['--lazy-mode'])), null);
  });

  it('-ot wins over -ngl and -ts splits the layers in order', () => {
    const m = measurePlacement(
      input({ params: { dev: ['CUDA0', 'CUDA1'], ts: [3, 1], ngl: 'all', ot: ['ffn_.*_exps=CPU'] } }),
    );
    assert.strictEqual(m.cpuExpertsBytes, 48 * 300 * MiB);
    assert.isTrue(Arr.every(m.layerDevice.slice(0, 37), (d) => d === 'CUDA0'));
    assert.isTrue(Arr.every(m.layerDevice.slice(37), (d) => d === 'CUDA1'));
  });

  it('no -dev means the dedicated cards; no -ngl means every layer', () => {
    const m = measurePlacement(input({ model: fakeModel({ layers: 12 }) }));
    assert.deepStrictEqual([...new Set(m.layerDevice)], ['CUDA0', 'CUDA1', 'Vulkan3']);
  });

  it('-ot to an unknown device is an issue, to a host buffer is RAM (#36)', () => {
    const unknown = measurePlacement(input({ params: { dev: ['CUDA0'], ot: ['exps=CUDA7'] } }));
    assert.deepStrictEqual(unknown.issues, ['unknown device: CUDA7 (-ot exps=CUDA7)']);
    assert.strictEqual(fitOf(input({ params: { dev: ['CUDA0'], ot: ['exps=CUDA7'] } })).verdict, 'no');
    const host = measurePlacement(input({ params: { dev: ['CUDA0'], ot: ['exps=CPU', 'norm=CUDA_Host'] } }));
    assert.deepStrictEqual(host.issues, []);
    assert.strictEqual(host.cpuExpertsBytes, 48 * 300 * MiB);
  });

  it('an -ot pattern that is not a regular expression is an issue, and the rule is ignored', () => {
    const m = measurePlacement(input({ params: { dev: ['CUDA0'], ngl: 'all', ot: ['exps[=CPU'] } }));
    assert.deepStrictEqual(m.issues, ['invalid -ot pattern: exps[']);
    assert.strictEqual(m.cpuExpertsBytes, 0);
  });
});

/** The totals per card (weights, KV cache and compute buffer) that llama-server (build 20dfac565) reports, in MiB. */
describe('the compute buffers of a placement', () => {
  /** Muse-Glimmer 1.5 30B NVFP4. */
  const muse = {
    ...fakeModel({ layers: 52, otherBytesPerLayer: 259.7 * MiB, embedBytes: 1362.7 * MiB, outputBytes: 720.4 * MiB }),
    embeddingLength: 6656,
    vocabSize: 202048,
    headCountKv: Arr.replicate(2, 52),
    slidingWindow: 2048,
    swaLayers: Arr.makeBy(52, (i) => i % 4 !== 3),
    feedForwardFloats: 3 * 19968,
    contextLength: 1048576,
  };
  const pair = { dev: ['CUDA0', 'CUDA1'], ts: [55, 58], ngl: 'all', fa: 'on' } as const;
  const onPair = (o: Partial<PlacementInput>) => measurePlacement(input({ model: muse, params: pair, ...o }));
  const mib = (m: ReturnType<typeof measurePlacement>, id: string) => (m.vram.get(id) ?? 0) / MiB;
  const q8 = { k: 'q8_0', v: 'q8_0' } as const;

  it('-ts splits the layers and the output, as llama.cpp does: 53 parts for 52 layers', () => {
    const m = onPair({ ctx: 32768, params: { ...pair, ts: [56, 56] } });
    assert.strictEqual(m.layerDevice.lastIndexOf('CUDA0'), 26);
    assert.closeTo(mib(m, 'CUDA0'), 7755, 20);
    assert.closeTo(mib(m, 'CUDA1'), 7951, 20);
  });

  it('-ngl N puts the output, then the last N - 1 layers on the cards', () => {
    const one = onPair({ ctx: 32768, params: { ...pair, dev: ['CUDA0'], ts: [1], ngl: 12 } });
    assert.strictEqual(one.layerDevice.lastIndexOf('CPU'), 40);
    const two = onPair({ ctx: 32768, params: { ...pair, ts: [1, 1], ngl: 40 } });
    assert.strictEqual(two.layerDevice.lastIndexOf('CPU'), 12);
    assert.strictEqual(two.layerDevice.lastIndexOf('CUDA0'), 32);
    assert.closeTo(mib(two, 'CUDA1'), 6132, 20);
    const all = onPair({ ctx: 32768, params: { ...pair, ts: [1, 1], ngl: 52 } });
    assert.strictEqual(all.layerDevice.lastIndexOf('CPU'), 0);
    assert.closeTo(mib(all, 'CUDA1'), 7788, 20);
  });

  it('the output follows the split like any layer: on the last card only when its share reaches it', () => {
    const alone = onPair({ ctx: 32768, params: { ...pair, dev: ['CUDA0'], ts: [1] } });
    const none = onPair({ ctx: 32768, params: { ...pair, sm: 'none' } });
    assert.deepStrictEqual([...none.vram], [...alone.vram, ['CUDA1', 0]]);
    const zero = onPair({ ctx: 32768, params: { ...pair, ts: [1, 0] } });
    assert.strictEqual(mib(zero, 'CUDA1'), 0);
    assert.strictEqual(zero.gpuWeights, alone.gpuWeights);
    // 3 layers on the cards, output included: at 0, 1/3 and 2/3 of a split that gives the first card 3/4.
    const few = onPair({ ctx: 32768, params: { ...pair, ts: [3, 1], ngl: 3 } });
    assert.strictEqual(mib(few, 'CUDA1'), 0);
    assert.isAbove(mib(few, 'CUDA0'), 2 * 259.7 + 720.4);
    // At -ngl 0 nothing is offloaded, the output included.
    const cpu = onPair({ ctx: 32768, params: { ...pair, ngl: 0 } });
    assert.strictEqual(cpu.gpuWeights, 0);
  });

  it('each card gets its own, in a pipeline when every layer is on the cards', () => {
    const m = onPair({ ctx: 32768 });
    assert.strictEqual(m.pipeline, 'on');
    assert.closeTo(mib(m, 'CUDA0'), 7487, 20);
    assert.closeTo(mib(m, 'CUDA1'), 8219, 20);
    // The token embeddings, and 307.63 MiB of inputs on the host.
    assert.closeTo(m.ram / MiB, 1362.7 + 307.63, 14);
  });

  it('without the memory for the 4 copies of the pipeline, llama.cpp keeps one: the size of the retry', () => {
    const m = onPair({ ctx: 1048576, kv: q8 });
    assert.strictEqual(m.pipeline, 'dropped');
    assert.closeTo(mib(m, 'CUDA0'), 12236, 20);
    assert.closeTo(mib(m, 'CUDA1'), 13497, 20);
  });

  it('no pipeline on one card, nor with -ot, -ncmoe, -sm none or layers in RAM', () => {
    const off = (params: PlacementInput['params']) => onPair({ params }).pipeline;
    assert.strictEqual(off({ ...pair, dev: ['CUDA0'], ts: [1] }), 'off');
    assert.strictEqual(off({ ...pair, ot: ['nomatch=CPU'] }), 'off');
    assert.strictEqual(off({ ...pair, ncmoe: 4 }), 'off');
    assert.strictEqual(off({ ...pair, sm: 'none' }), 'off');
    assert.strictEqual(off({ ...pair, ngl: 40 }), 'off');
    assert.strictEqual(off(pair), 'on');
  });

  it('the first card computes for the layers in RAM, even with none of its own', () => {
    const none = onPair({ ctx: 32768, params: { ...pair, dev: ['CUDA0'], ts: [1], ngl: 0 } });
    // 270.42 MiB measured, with 71.3 MiB tensors; the layers of this fake are one tensor of 259.7 MiB.
    assert.closeTo(mib(none, 'CUDA0'), 270.42 - 71.3 + 259.7, 30);
  });

  it('without a card, the whole graph is in RAM', () => {
    const m = onPair({ ctx: 4096, params: { ngl: 0, dev: ['none'] } });
    assert.deepStrictEqual([...m.vram], []);
    assert.closeTo(m.ram / MiB, muse.fileBytes / MiB + 208 + 190.15, 1);
  });

  it('llama-bench keeps the logits of the whole micro-batch on the last card', () => {
    const server = onPair({ ctx: 4096 });
    const bench = onPair({ ctx: 4096, outputs: 512 });
    assert.strictEqual(mib(bench, 'CUDA0'), mib(server, 'CUDA0'));
    assert.isAbove(mib(bench, 'CUDA1'), mib(server, 'CUDA1') + 200);
  });
});

describe('fitOf', () => {
  it('says fits, tight, then no as the model grows', () => {
    const verdict = (perLayer: number) =>
      fitOf(
        input({
          model: fakeModel({ layers: 40, otherBytesPerLayer: perLayer * MiB }),
          params: { dev: ['CUDA0'], ngl: 'all' },
        }),
      ).verdict;
    assert.strictEqual(verdict(300), 'fits');
    assert.strictEqual(verdict(332), 'tight');
    assert.strictEqual(verdict(420), 'no');
    const unknown = fitOf(input({ params: { dev: ['CUDA7'] } }));
    assert.strictEqual(unknown.verdict, 'no');
    assert.include(unknown.reason ?? '', 'CUDA7');
  });

  it('a RAM overflow is tight, never no (mmap reads the rest from disk)', () => {
    const f = fitOf(input({ params: { dev: ['CUDA0'], ngl: 'all', ncmoe: 48 }, ramAvailableBytes: 4 * GiB }));
    assert.strictEqual(f.verdict, 'tight');
    assert.include(f.reason ?? '', 'RAM');
  });
});
