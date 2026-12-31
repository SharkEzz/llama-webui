import { assert, describe, it } from '@effect/vitest';
import { SweepSpec, type SweepSpecInput, sweepCtx } from '@llama-webui/shared';
import { Array as Arr, Effect, Schema } from 'effect';
import { fakeModel, hw3 } from '../testing/tuning.ts';
import { fitOf } from './placement.ts';
import { planSweep } from './space.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const moe = fakeModel({ layers: 48, experts: 128, expertBytesPerLayer: 310 * MiB, otherBytesPerLayer: 30 * MiB });
const specOf = (input: SweepSpecInput) => Schema.decodeEffect(SweepSpec)(input).pipe(Effect.orDie);

describe('planSweep', () => {
  it.effect('counts the loads at the measured bandwidth of the disk, and plans a context the prompt fits in', () =>
    Effect.gen(function* () {
      const spec = yield* specOf({
        name: 's',
        modelPath: '/m/a.gguf',
        preset: 'chat',
        r: 1,
        serverArgs: ['-c', '4096'],
        space: {},
      });
      const input = { model: moe, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 };
      const at = (diskBytesPerSec?: number) => planSweep({ ...input, diskBytesPerSec }).estimatedSeconds;
      const slow = 500 * 1024 ** 2;
      assert.strictEqual(at(slow), Math.round(moe.fileBytes / slow + 10));
      assert.isBelow(at(), at(slow));
      const ramOf = (p: number) => planSweep({ ...input, spec: { ...spec, p } }).items[0]?.fit;
      assert.notDeepEqual(ramOf(16384), ramOf(1024));
    }),
  );

  it.effect('crosses -ncmoe with device sets and drops what does not fit unless asked', () =>
    Effect.gen(function* () {
      const spec = yield* specOf({
        name: 's',
        modelPath: '/m/fake.gguf',
        preset: 'chat',
        base: { ngl: 'all', fa: 'on' },
        space: { ncmoe: [0, 8, 16], dev: [['CUDA0'], ['CUDA0', 'CUDA1']] },
      });
      const plan = planSweep({ model: moe, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 });
      assert.lengthOf(plan.items, 4); // CUDA0 alone: -ncmoe 0 and 8 do not fit
      assert.strictEqual(plan.excluded, 2);
      assert.strictEqual(plan.items[0]?.label, '-ncmoe 0 · -dev CUDA0,CUDA1');
      assert.isAbove(plan.estimatedSeconds, 0);
      const all = planSweep({
        model: moe,
        hw: hw3(),
        spec: { ...spec, includeUnfit: true },
        mmprojBytes: 0,
        draftBytes: 0,
      });
      assert.lengthOf(all.items, 6);
      assert.strictEqual(all.items[0]?.fit.verdict, 'no');
    }),
  );

  it.effect(
    'counts a per-layer embedding table in RAM when the llama-bench or the server flags turn lazy reading off',
    () =>
      Effect.gen(function* () {
        const model = fakeModel({
          arch: 'gemma4',
          layers: 48,
          otherBytesPerLayer: 30 * MiB,
          perLayerEmbedBytes: 11 * GiB,
        });
        const base = {
          name: 's',
          modelPath: '/m/fake.gguf',
          preset: 'chat',
          base: { ngl: 'all', dev: ['CUDA0', 'CUDA1'] },
          space: { ncmoe: [0] },
        } as const;
        const ramOf = (input: SweepSpecInput) =>
          Effect.map(
            specOf(input),
            (spec) => planSweep({ model, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 }).items[0]?.fit.ramBytes ?? 0,
          );
        const lazy = yield* ramOf(base);
        const bench = yield* ramOf({ ...base, benchArgs: ['-lzm', 'off'] });
        const server = yield* ramOf({ ...base, serverArgs: ['--lazy-mode', 'off'] });
        const both = yield* ramOf({ ...base, benchArgs: ['-lzm', 'on'], serverArgs: ['--lazy-mode', 'off'] });
        assert.strictEqual(bench, lazy + 11 * GiB);
        assert.strictEqual(server, lazy + 11 * GiB);
        assert.strictEqual(both, lazy + 11 * GiB);
      }),
  );

  it.effect('defaults each phase to auto for a small table unless both explicitly enable lazy loading', () =>
    Effect.gen(function* () {
      const model = fakeModel({ arch: 'gemma4', perLayerEmbedBytes: GiB });
      const spec = yield* specOf({ name: 's', modelPath: model.path, preset: 'chat' });
      const on = ['-lzm', 'on'];
      const ram = (benchArgs: string[], serverArgs: string[]) =>
        planSweep({ model, hw: hw3(), spec: { ...spec, benchArgs, serverArgs }, mmprojBytes: 0, draftBytes: 0 })
          .items[0]!.fit.ramBytes;
      assert.strictEqual(ram(on, []), ram(on, on) + GiB);
      assert.strictEqual(ram([], on), ram(on, on) + GiB);
    }),
  );

  it.effect('excludes a configuration when only validation needs the table on CUDA0', () =>
    Effect.gen(function* () {
      const model = fakeModel({ arch: 'gemma4', perLayerEmbedBytes: 11 * GiB });
      const spec = yield* specOf({
        name: 's',
        modelPath: model.path,
        preset: 'chat',
        base: { ngl: 'all', dev: ['CUDA0'], ot: ['per_layer_token_embd=CUDA0'] },
        benchArgs: ['-lzm', 'on'],
        serverArgs: ['--lazy-mode', 'off'],
      });
      const plan = { model, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 };
      assert.strictEqual(planSweep(plan).excluded, 1);
      assert.strictEqual(planSweep({ ...plan, spec: { ...spec, serverArgs: [] } }).excluded, 0);
    }),
  );

  it.effect('counts the logits that llama-bench keeps for the whole micro-batch, which llama-server does not', () =>
    Effect.gen(function* () {
      const model = { ...fakeModel({ layers: 36, otherBytesPerLayer: 358 * MiB }), vocabSize: 262144 };
      const spec = yield* specOf({
        name: 's',
        modelPath: '/m/fake.gguf',
        preset: 'chat',
        p: 2048,
        base: { ngl: 'all', dev: ['CUDA0'] },
        space: { ub: [512, 2048] },
      });
      const plan = planSweep({ model, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 });
      // -ub 2048: 2 GiB of logits on the card. The prompt of a -p 512 run never fills such a micro-batch.
      assert.deepStrictEqual(
        Arr.map(plan.items, (i) => i.params.ub),
        [512],
      );
      const short = planSweep({ model, hw: hw3(), spec: { ...spec, p: 512 }, mmprojBytes: 0, draftBytes: 0 });
      assert.strictEqual(short.excluded, 0);
    }),
  );

  it.effect('measures an item with the V cache llama.cpp gives it: f16 when only -ctk is set', () =>
    Effect.gen(function* () {
      const spec = yield* specOf({
        name: 's',
        modelPath: '/m/fake.gguf',
        preset: 'chat',
        base: { ngl: 'all', dev: ['CUDA0', 'CUDA1'], ctk: 'q8_0' },
        space: { ncmoe: [0] },
      });
      const plan = planSweep({ model: moe, hw: hw3(), spec, mmprojBytes: 0, draftBytes: 0 });
      const params = plan.items[0]?.params ?? {};
      const fitWith = (v: 'f16' | 'q8_0') =>
        fitOf({
          model: moe,
          devices: hw3().devices,
          params,
          ctx: sweepCtx(spec),
          kv: { k: 'q8_0', v },
          ub: 512,
          mmprojBytes: 0,
          draftBytes: 0,
          ramAvailableBytes: hw3().ramAvailableBytes,
        });
      assert.deepStrictEqual(plan.items[0]?.fit, fitWith('f16'));
      assert.notDeepEqual(plan.items[0]?.fit, fitWith('q8_0'));
    }),
  );
});
