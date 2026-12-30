import { assert, describe, it } from '@effect/vitest';
import type { BenchParams } from '@llama-webui/shared';
import { Array as Arr, Option, String as Str } from 'effect';
import { fakeModel, hw3 } from '../testing/tuning.ts';
import { type EstimateInput, estimate, locksMemory } from './estimate.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

const run = (o: Partial<EstimateInput> & Pick<EstimateInput, 'model'>) =>
  estimate({ hw: hw3(), preset: 'chat', mmprojBytes: 0, draftBytes: 0, ...o });
const rowOf = (e: ReturnType<typeof estimate>, flag: string) => Arr.findFirst(e.rows, (r) => r.flag === flag);
const hasWarning = (e: ReturnType<typeof estimate>, text: string) => Arr.some(e.warnings, Str.includes(text));
const cpuOnly = { ...hw3(), devices: Arr.filter(hw3().devices, (d) => d.id === 'BLAS') };

describe('estimate', () => {
  it('a draft model takes its size on the first card (#174)', () => {
    const model = fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB });
    const pinned: BenchParams = {
      ngl: 'all',
      dev: ['CUDA0', 'CUDA1'],
      ts: [1, 1],
      fa: 'on',
      ctk: 'q8_0',
      ub: 512,
      // Turns the pipeline off, whose copies llama.cpp would give up for the draft.
      ot: ['nomatch=CPU'],
    };
    const without = run({ model, pinned, ctx: 8192, draftBytes: 0 });
    const withDraft = run({ model, pinned, ctx: 8192, draftBytes: 2 * GiB });
    assert.isTrue(without.ok);
    const bytes = (e: ReturnType<typeof estimate>) => Arr.map(e.fit.vram, (d) => d.bytes);
    const [first0 = 0, second0 = 0] = bytes(without);
    const [first2 = 0, second2 = 0] = bytes(withDraft);
    assert.strictEqual(first2 - first0, 2 * GiB);
    assert.strictEqual(second2, second0);
    // A draft that fills the first card's headroom exactly still fits; a MiB more does not.
    const headroom = (without.fit.vram[0]?.budget ?? 0) - first0;
    assert.isAbove(headroom, 0);
    assert.isTrue(run({ model, pinned, ctx: 8192, draftBytes: headroom }).ok);
    assert.isFalse(run({ model, pinned, ctx: 8192, draftBytes: headroom + MiB }).ok);
  });

  it('-ts leaves room on every card for its own compute buffer, not on the first one alone', () => {
    const e = run({ model: fakeModel({ layers: 36, otherBytesPerLayer: 325 * MiB }) });
    const [first = 0, second = 0] = e.params.ts ?? [];
    assert.isAtMost(Math.abs(first - second), 1);
    assert.strictEqual(Option.getOrThrow(rowOf(e, '-dev')).why, '2 cards, each with its own compute buffers');
  });

  it('a context that fits only without pipeline parallelism is kept, with a warning', () => {
    const wide = { ...fakeModel({ layers: 36, otherBytesPerLayer: 320 * MiB }), contextLength: 1048576 };
    const model = { ...wide, headCountKv: Arr.replicate(1, 36) };
    const pinned: BenchParams = { dev: ['CUDA0', 'CUDA1'] };
    const long = run({ model, preset: 'context', pinned });
    assert.isTrue(long.ok);
    assert.strictEqual(long.ctx, 1048576);
    assert.isTrue(hasWarning(long, 'pipeline parallelism'));
    assert.isFalse(hasWarning(run({ model, pinned }), 'pipeline parallelism'));
  });

  it('the big preset puts experts on the CPU and uses the three cards', () => {
    const model = fakeModel({
      layers: 48,
      experts: 128,
      expertBytesPerLayer: 2.1 * GiB,
      otherBytesPerLayer: 100 * MiB,
    });
    assert.isAbove(model.fileBytes, 100 * GiB);
    const e = run({ model, preset: 'big' });
    assert.isTrue(e.ok);
    assert.deepStrictEqual(e.params.dev, ['CUDA0', 'CUDA1', 'Vulkan3']);
    assert.isAbove(e.params.ncmoe ?? 0, 0);
    assert.isAbove(e.ramOverflowBytes, 0);
    assert.isAbove(e.diskReadBytesPerToken, 0);
    assert.isTrue(hasWarning(e, 'NVMe'));
    assert.include(e.serverArgs, '-ncmoe');
    assert.include(Arr.join(e.serverArgs, ' '), '--fit off');
  });

  it('a dense model that fits on one card gets -ngl all and one CUDA device', () => {
    const e = run({ model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }) });
    assert.isTrue(e.ok);
    assert.deepInclude(e.params, { ngl: 'all', fa: 'on', t: 6 });
    assert.deepStrictEqual(e.params.dev, ['CUDA0']);
    assert.isUndefined(e.params.ts);
    assert.strictEqual(e.ctx, 32768);
    assert.notStrictEqual(e.fit.verdict, 'no');
  });

  it('a MoE that overflows one card is split before its experts go to RAM', () => {
    const model = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB });
    const e = run({ model });
    assert.deepStrictEqual(e.params.dev, ['CUDA0', 'CUDA1']);
    assert.isUndefined(e.params.ncmoe);
    assert.lengthOf(e.params.ts ?? [], 2);
  });

  it('pinned values are kept, and -ncmoe on a dense model warns', () => {
    const e = run({ model: fakeModel({ layers: 36 }), pinned: { ncmoe: 4, dev: ['CUDA1'] } });
    assert.deepStrictEqual(e.params.dev, ['CUDA1']);
    assert.strictEqual(e.params.ncmoe, 4);
    assert.isTrue(hasWarning(e, 'dense model'));
  });

  it('a CUDA pair with margin beats a single card at the limit, and the AMD card alone comes after the CUDA pair', () => {
    for (const mb of [318, 330]) {
      const e = run({ model: fakeModel({ layers: 36, otherBytesPerLayer: mb * MiB }) });
      assert.deepStrictEqual(
        { mb, dev: e.params.dev, verdict: e.fit.verdict },
        { mb, dev: ['CUDA0', 'CUDA1'], verdict: 'fits' },
      );
      assert.strictEqual(e.ctx, 32768);
    }
  });

  it('pinned -fa and -ctk show up in the rows and the kv field, not the searched values (#36)', () => {
    const e = run({
      model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }),
      pinned: { fa: 'auto', ctk: 'q4_0' },
    });
    const args = Arr.join(e.serverArgs, ' ');
    assert.include(args, '-fa auto');
    assert.include(args, '-ctk q4_0');
    assert.strictEqual(Option.getOrThrow(rowOf(e, '-fa')).value, 'auto');
    const ctv = e.params.ctv;
    assert.strictEqual(Option.getOrThrow(rowOf(e, '-ctk / -ctv')).value, ctv === 'q4_0' ? 'q4_0' : `q4_0 / ${ctv}`);
    assert.include(Option.getOrThrow(rowOf(e, '-c')).why, 'q4_0');
    assert.strictEqual(e.kv, 'q4_0');
  });

  it('an -ot rule to an unknown device is reported and does not fit (#36)', () => {
    const model = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB });
    const e = run({ model, pinned: { ot: ['exps=CUDA7'] } });
    assert.strictEqual(e.fit.verdict, 'no');
    assert.isTrue(hasWarning(e, 'CUDA7'));
  });

  it('when nothing fits because of RAM, the reason names RAM, not the all-GPU fallback (#25)', () => {
    // 72 GiB of experts: too much for the three cards, so experts must go to RAM, but only 10 GiB is available.
    const model = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 1.5 * GiB, otherBytesPerLayer: 50 * MiB });
    const e = run({ model, hw: hw3({ ramAvailableGiB: 10 }), preset: 'fit' });
    assert.isFalse(e.ok);
    assert.match(e.reason ?? '', /^not enough RAM: .* needed with weights in RAM, 10\.0 GiB available$/);
    // The per-device detail of the fallback stays on the bars.
    assert.isAbove(e.fit.vram.length, 0);
  });

  it('with -fa off, an f8_e4m3 cache keeps the model on a CUDA card where f16 does not fit', () => {
    const model = fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB });
    // -ub 64: the scores of 32 heads over 131,072 cells take 1 GiB, 8 GiB with the default 512.
    const e = run({ model, ctx: 131072, pinned: { fa: 'off', dev: ['CUDA0'], ub: 64 } });
    assert.deepInclude(e.params, { ngl: 'all', fa: 'off', ctk: 'f8_e4m3', ctv: 'f8_e4m3' });
    assert.deepStrictEqual(e.params.dev, ['CUDA0']);
    assert.strictEqual(e.kv, 'f8_e4m3');
    assert.strictEqual(Option.getOrThrow(rowOf(e, '-ctk / -ctv')).why, 'cache halved, works without flash attention');
    assert.isFalse(hasWarning(e, 'flash attention'));
  });

  it('with -fa off, the estimator never picks f8_e4m3 on a Vulkan card', () => {
    const model = fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB });
    const e = run({ model, ctx: 131072, pinned: { fa: 'off', dev: ['Vulkan3'] } });
    assert.strictEqual(e.params.ctk, 'f16');
    assert.strictEqual(e.params.ctv, 'f16');
  });

  it('with -fa off and the largest context, f8_e4m3 only wins when f16 cannot reach the model context', () => {
    const pinned: BenchParams = { fa: 'off', dev: ['CUDA0'], ub: 64 };
    const small = run({ model: fakeModel({ layers: 36 }), preset: 'context', pinned });
    assert.deepInclude(small.params, { ngl: 'all', ctk: 'f16', ctv: 'f16' });
    assert.strictEqual(small.ctx, 131072);
    // 32 KV heads: f16 cannot hold the 131072 tokens of the model, f8_e4m3 goes further.
    const model = { ...fakeModel({ layers: 36, otherBytesPerLayer: 200 * MiB }), headCountKv: Arr.replicate(32, 36) };
    const f16 = run({ model, preset: 'context', pinned: { ...pinned, ctk: 'f16', ctv: 'f16' } });
    const big = run({ model, preset: 'context', pinned });
    assert.deepInclude(big.params, { ctk: 'f8_e4m3', ctv: 'f8_e4m3' });
    assert.isAbove(big.ctx, f16.ctx);
  });

  it('a pinned f8_e4m3 cache is not called quantized and warns on a Vulkan card', () => {
    const model = fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB });
    const pinned: BenchParams = { fa: 'on', ctk: 'f8_e4m3', ctv: 'f8_e4m3' };
    const cuda = run({ model, pinned: { ...pinned, dev: ['CUDA0'] } });
    assert.strictEqual(Option.getOrThrow(rowOf(cuda, '-fa')).why, 'faster attention, smaller compute buffers');
    assert.isFalse(hasWarning(cuda, 'f8_e4m3'));
    const vulkan = run({ model, pinned: { ...pinned, dev: ['Vulkan3'] } });
    assert.strictEqual(vulkan.params.ctk, 'f8_e4m3');
    assert.include(vulkan.warnings, 'only CUDA and the CPU support an f8_e4m3 KV cache: Vulkan3 may fail');
  });

  it('a partial offload with RAM to spare recommends --load-mode mmap+mlock and warns of slow generation', () => {
    const e = run({ model: fakeModel({ layers: 60, otherBytesPerLayer: 500 * MiB }), pinned: { dev: ['CUDA0'] } });
    assert.isTrue(e.ok);
    assert.strictEqual(e.params.ngl, 25);
    assert.strictEqual(e.serverArgs[e.serverArgs.indexOf('--load-mode') + 1], 'mmap+mlock');
    assert.notInclude(e.serverArgs, '--mlock');
    assert.strictEqual(Option.getOrThrow(rowOf(e, '--load-mode')).value, 'mmap+mlock');
    assert.strictEqual(Option.getOrThrow(rowOf(e, '-ngl')).why, 'the output and 24 of 60 layers fit, the rest in RAM');
    assert.include(e.warnings, 'slow generation: 36 of 60 layers in RAM');
  });

  it('a pinned -ngl above the layer count leaves none in RAM', () => {
    const e = run({ model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }), pinned: { ngl: 99 } });
    assert.isFalse(hasWarning(e, 'slow generation'));
    assert.include(Option.getOrThrow(rowOf(e, '-ngl')).why, '36 of 36 layers');
  });

  it('several NUMA nodes add --numa distribute', () => {
    const e = run({
      model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }),
      hw: { ...hw3(), cpu: { ...hw3().cpu, numaNodes: 2 } },
    });
    assert.include(Arr.join(e.serverArgs, ' '), '--numa distribute');
    assert.strictEqual(Option.getOrThrow(rowOf(e, '--numa')).value, 'distribute');
    assert.notInclude(run({ model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }) }).serverArgs, '--numa');
  });

  it('without a GPU, everything runs in RAM', () => {
    const e = run({ model: fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB }), hw: cpuOnly });
    assert.isTrue(e.ok);
    assert.deepInclude(e.params, { ngl: 0 });
    assert.deepStrictEqual(e.params.dev, ['none']);
    assert.include(e.warnings, 'not enough VRAM: everything in RAM');
  });

  it('a pinned context of 0 counts as none', () => {
    const model = fakeModel({ layers: 36, otherBytesPerLayer: 120 * MiB });
    assert.strictEqual(run({ model, ctx: 0 }).ctx, run({ model }).ctx);
  });
});

describe('the MoE cache (#213)', () => {
  // 86 GiB of experts for three cards of 15 GiB each.
  const model = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 1.8 * GiB, otherBytesPerLayer: 50 * MiB });
  const hw = hw3({ ramAvailableGiB: 100 });
  const argsOf = (e: ReturnType<typeof estimate>) => Arr.join(e.serverArgs, ' ');

  it('replaces -ncmoe, -b and -ub when the build has it, and params keep them for llama-bench', () => {
    const plain = run({ model, hw });
    const e = run({ model, hw, hasMoeCache: true, moeCache: true });
    assert.isNull(plain.moeCache);
    assert.isTrue(e.moeCache);
    assert.include(argsOf(e), '-cmoe --moe-cache-fit -c 32768 --fit off');
    for (const flag of ['-ncmoe', '-b', '-ub']) assert.notInclude(e.serverArgs, flag);
    assert.deepStrictEqual(e.params, plain.params);
    assert.isTrue(Option.isNone(rowOf(e, '-ncmoe')));
    assert.include(Option.getOrThrow(rowOf(e, '--moe-cache-fit')).why, 'copied to CUDA0, CUDA1, Vulkan3');
  });

  it('fills the VRAM left on the cards without going over, and counts every expert in RAM', () => {
    const e = run({ model, hw, hasMoeCache: true, moeCache: true });
    const plain = run({ model, hw });
    assert.isAbove(e.fit.ramBytes, plain.fit.ramBytes);
    assert.isAbove(e.fit.ramBytes, 86 * GiB);
    for (const v of e.fit.vram) {
      assert.isAbove(v.cacheBytes ?? 0, GiB, v.device);
      assert.isAtMost(v.bytes + (v.cacheBytes ?? 0), v.budget + 1, v.device);
    }
  });

  it('is not larger than the experts', () => {
    const small = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB });
    const e = run({
      model: small,
      hw,
      hasMoeCache: true,
      moeCache: true,
      preset: 'context',
      pinned: { dev: ['CUDA0'] },
    });
    assert.isTrue(e.moeCache);
    const cache = Arr.reduce(e.fit.vram, 0, (sum, v) => sum + (v.cacheBytes ?? 0));
    assert.isAtMost(cache, 48 * 300 * MiB + 1);
  });

  it('gives way to -ncmoe when it is switched off, and says there is a choice', () => {
    const e = run({ model, hw, hasMoeCache: true, moeCache: false });
    assert.isFalse(e.moeCache);
    assert.deepStrictEqual({ ...e, moeCache: null }, run({ model, hw }));
  });

  it('is the default only when llama-server can lock every expert in RAM: CUDA cards, 4 GiB to spare', () => {
    const byDefault = (ramAvailableGiB: number, dev: ReadonlyArray<string>) =>
      run({ model, hw: hw3({ ramAvailableGiB }), hasMoeCache: true, pinned: { dev } });
    assert.isTrue(byDefault(100, ['CUDA0', 'CUDA1']).moeCache);
    assert.isFalse(byDefault(89, ['CUDA0', 'CUDA1']).moeCache);
    assert.isFalse(byDefault(100, ['CUDA0', 'CUDA1', 'Vulkan3']).moeCache);
    const asked = run({
      model,
      hw: hw3({ ramAvailableGiB: 89 }),
      hasMoeCache: true,
      moeCache: true,
      pinned: { dev: ['CUDA0', 'CUDA1'] },
    });
    assert.isTrue(asked.moeCache);
    assert.isTrue(hasWarning(asked, 'may be slower than -ncmoe'));
  });

  it('there is no choice with a pinned -ncmoe or -ot, a dense model, a model the cards hold, or too little RAM', () => {
    const none = (why: string, o: Partial<EstimateInput>) =>
      assert.isNull(run({ model, hw, hasMoeCache: true, moeCache: true, ...o }).moeCache, why);
    none('-ncmoe', { pinned: { ncmoe: 44 } });
    none('-ot', { pinned: { ot: ['blk\\.[0-9]\\.ffn_.*_exps=CPU'] } });
    none('dense', { model: fakeModel({ layers: 60, otherBytesPerLayer: 900 * MiB }) });
    // The preset for large models puts an expert layer in RAM whatever the size of the model.
    const small = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 300 * MiB, otherBytesPerLayer: 30 * MiB });
    assert.isAbove(run({ model: small, hw, preset: 'big' }).params.ncmoe ?? 0, 0);
    none('fits', { model: small, preset: 'big' });
    // The experts -ncmoe leaves in RAM fit there, all of them do not.
    const tight = hw3({ ramAvailableGiB: 80 });
    assert.isAbove(run({ model, hw: tight }).params.ncmoe ?? 0, 0);
    none('RAM', { hw: tight });
  });

  it('keeps a pinned -ub, and says that locked RAM is lost to other programs', () => {
    const cuda = { ub: 1024, dev: ['CUDA0', 'CUDA1'] };
    const e = run({ model, hw, hasMoeCache: true, moeCache: true, pinned: cuda });
    assert.include(argsOf(e), '-ub 1024');
    assert.notInclude(e.serverArgs, '-b');
    assert.include(Option.getOrThrow(rowOf(e, '-cmoe')).why, 'locked, which other programs cannot use');
    // llama-server does not pin the experts with less than 4 GiB to spare, nor for a Vulkan card.
    for (const o of [{ hw: hw3({ ramAvailableGiB: 89 }), pinned: cuda }, { hw }])
      assert.include(
        Option.getOrThrow(rowOf(run({ model, hasMoeCache: true, moeCache: true, ...o }), '-cmoe')).why,
        'as they are needed',
      );
  });
});

describe('locksMemory', () => {
  it('reads --load-mode and -lm, separate or after =: llama.cpp dropped --mlock', () => {
    assert.isTrue(locksMemory(['-c', '4096', '--load-mode', 'mmap+mlock']));
    assert.isTrue(locksMemory(['-lm', 'mlock']));
    assert.isTrue(locksMemory(['--load-mode=mmap+mlock']));
    assert.isFalse(locksMemory(['--load-mode', 'mmap']));
    assert.isFalse(locksMemory(['--mlock']));
    assert.isFalse(locksMemory(['--load-mode']));
  });
});
