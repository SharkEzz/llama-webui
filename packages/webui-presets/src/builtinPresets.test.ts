import { PRESET_IDS, type PresetId } from '@llama-webui/shared';
import { Array as Arr, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { builtinPreset, builtinPresets } from './builtinPresets.ts';
import type { EstimateView, PresetContext } from './context.ts';
import { LEGACY_SNAPSHOTS } from './legacy.ts';
import { resolveObjective, resolveSpace, snapshot } from './resolve.ts';
import { scoreFn } from './score.ts';
import { CONTEXT, HOST_ONLY, NO_GPU } from './testing/context.ts';

const objectiveOf = (id: PresetId, context: PresetContext = CONTEXT) =>
  Result.getOrThrow(resolveObjective({ preset: builtinPreset(id).compiled, context }));

const spaceOf = (id: PresetId, estimate: Partial<EstimateView>, context: PresetContext = CONTEXT) =>
  Result.getOrThrow(
    resolveSpace({
      preset: builtinPreset(id).compiled,
      context: { ...context, estimate: { ...context.estimate, ...estimate } },
    }),
  );

const snapshotOf = (id: PresetId, context: PresetContext = CONTEXT) =>
  Result.getOrThrow(snapshot({ id, preset: builtinPreset(id).compiled, context }));

describe('the shipped presets', () => {
  it('the five shipped presets compile without a diagnostic, in the order of PRESET_IDS', () => {
    for (const p of builtinPresets()) assert.deepStrictEqual(p.compiled.diagnostics, []);
    assert.deepStrictEqual(
      Arr.map(builtinPresets(), (p) => p.id),
      [...PRESET_IDS],
    );
    assert.deepStrictEqual(
      Arr.map(builtinPresets(), (p) => [p.name, p.description]),
      [
        ['Responsive chat', 'generation throughput first, 32k context'],
        ['Agent & RAG', 'long prompts: prompt processing and generation'],
        ['Max context', 'the largest context that fits, then generation'],
        ['Make the model fit', 'get it to start and reply, even slowly'],
        ['100 GB model', 'MoE experts in RAM, attention and norms on all cards'],
      ],
    );
  });

  it('each shipped preset resolves to the objective it had in TypeScript', () => {
    assert.deepStrictEqual(objectiveOf('chat'), {
      ctxTarget: 32768,
      ctxMin: 8192,
      kvPreferred: 'f16',
      ub: 512,
      placement: 'auto',
      ramOverflow: 'refuse',
    });
    assert.deepStrictEqual(objectiveOf('agent'), {
      ctxTarget: 65536,
      ctxMin: 16384,
      kvPreferred: 'q8_0',
      ub: 2048,
      placement: 'auto',
      ramOverflow: 'refuse',
    });
    assert.strictEqual(objectiveOf('context').ctxTarget, 'unlimited');
    assert.deepStrictEqual(objectiveOf('fit'), {
      ctxTarget: 8192,
      ctxMin: 8192,
      kvPreferred: 'q8_0',
      ub: 512,
      placement: 'auto',
      ramOverflow: 'refuse',
    });
    assert.deepStrictEqual(objectiveOf('big'), {
      ctxTarget: 32768,
      ctxMin: 8192,
      kvPreferred: 'q8_0',
      ub: 512,
      placement: 'wide',
      ramOverflow: 'allow',
    });
  });

  it('the search space follows the estimate', () => {
    assert.deepStrictEqual(spaceOf('agent', { ncmoe: 12, dev: ['CUDA0'] }), {
      ncmoe: [4, 8, 12, 16, 20],
      dev: [['CUDA0'], ['CUDA0', 'CUDA1', 'Vulkan3'], ['CUDA0', 'CUDA1'], ['Vulkan3']],
      ub: [512, 2048],
    });
    assert.deepStrictEqual(spaceOf('chat', { ncmoe: 2, dev: [] }), {
      ncmoe: [2, 6, 10],
      dev: [['CUDA0', 'CUDA1', 'Vulkan3'], ['CUDA0', 'CUDA1'], ['Vulkan3']],
    });
  });

  it('on a machine without a card, the shipped presets resolve and sweep no device (#176)', () => {
    for (const context of [NO_GPU, HOST_ONLY]) {
      for (const id of PRESET_IDS) {
        assert.isTrue(Result.isSuccess(resolveObjective({ preset: builtinPreset(id).compiled, context })), id);
        assert.isTrue(Result.isSuccess(snapshot({ id, preset: builtinPreset(id).compiled, context })), id);
        assert.isTrue(Result.isSuccess(resolveSpace({ preset: builtinPreset(id).compiled, context })), id);
      }
      assert.deepStrictEqual(spaceOf('chat', { ncmoe: 0, dev: ['none'] }, context), {});
    }
  });

  it('the frozen snapshots are the snapshots of the shipped presets today', () => {
    for (const id of PRESET_IDS) assert.deepStrictEqual(snapshotOf(id), LEGACY_SNAPSHOTS[id]);
    assert.strictEqual(
      scoreFn('0.6 * pp + 0.4 * tg')({ pp: 1005, tg: 49.5, ctx: 8192, vramPeakMib: null, draftAcceptPct: null }),
      0.6 * 1005 + 0.4 * 49.5,
    );
    assert.strictEqual(
      scoreFn('ctx * 1000000 + tg')({ pp: 1, tg: 49.5, ctx: 131072, vramPeakMib: null, draftAcceptPct: null }),
      131072 * 1e6 + 49.5,
    );
  });
});
