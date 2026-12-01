import { assert, describe, it } from '@effect/vitest';
import { compile } from '@llama-webui/presets';
import { PRESET_IDS } from '@llama-webui/shared';
import { Array as Arr, Option, Result, String as Str } from 'effect';
import type { PresetUse } from '../presets/Presets.ts';
import { fakeModel, hw3, NO_SOFTWARE } from '../testing/tuning.ts';
import { TUNING_CASES } from '../testing/tuningCases.ts';
import { presetContext } from './presetContext.ts';
import { evaluatePreset, recommend, shippedUse } from './recommend.ts';

const GiB = 1024 ** 3;

describe('recommend', () => {
  it('recommend gives the estimate and the space of the preset', () => {
    const e = Result.getOrThrow(
      recommend({
        model: fakeModel({ experts: 128, expertBytesPerLayer: 2.1 * GiB }),
        hw: hw3(),
        preset: shippedUse('agent'),
        mmprojBytes: 0,
        draftBytes: 0,
        software: NO_SOFTWARE,
      }),
    );
    assert.deepStrictEqual(e.space.ub, [512, 2048]);
    assert.strictEqual(e.preset, 'agent');
  });

  it('the objective of the preset drives the estimate: big spreads over every card and accepts an overflow', () => {
    const input = {
      model: fakeModel({ experts: 128, expertBytesPerLayer: 2.1 * GiB }),
      hw: hw3(),
      mmprojBytes: 0,
      draftBytes: 0,
      software: NO_SOFTWARE,
    };
    const big = Result.getOrThrow(recommend({ ...input, preset: shippedUse('big') }));
    assert.deepStrictEqual(big.params.dev, ['CUDA0', 'CUDA1', 'Vulkan3']);
    assert.isTrue(Arr.some(big.rows, (r) => r.flag === '-ncmoe' && Str.includes('attention, norms')(r.why)));
    const chat = Result.getOrThrow(recommend({ ...input, preset: shippedUse('chat') }));
    assert.isFalse(Arr.some(chat.rows, (r) => Str.includes('attention, norms')(r.why)));
  });

  it('on a machine without a card, the space sweeps no device (#176)', () => {
    const hw = { ...hw3(), devices: Arr.filter(hw3().devices, (d) => d.id === 'BLAS') };
    const e = Result.getOrThrow(
      recommend({
        model: fakeModel(),
        hw,
        preset: shippedUse('chat'),
        mmprojBytes: 0,
        draftBytes: 0,
        software: NO_SOFTWARE,
      }),
    );
    assert.isUndefined(e.space.dev);
  });

  /** The first case of the parity cases whose machine has two cards or more. */
  const input = Option.getOrThrow(
    Arr.findFirst(
      Arr.map(TUNING_CASES, (c) => c.input),
      (i) => presetContext({ hw: i.hw, model: i.model, software: NO_SOFTWARE }).gpus.length >= 2,
    ),
  );
  const cards = presetContext({ hw: input.hw, model: input.model, software: NO_SOFTWARE }).gpus.length;
  const use = (body: string, held = false): PresetUse => ({ id: 'x', compiled: compile(`preset "x"\n${body}`), held });

  it("a preset's pins sit under the user's, and what it sets comes with the estimate (#176)", () => {
    const preset = use('pin t = 4\npin sm = tensor\nflag "--jinja"\nflag "-np" = 2\nenv "GGML_CUDA_P2P" = 1');
    const e = Result.getOrThrow(recommend({ ...input, software: NO_SOFTWARE, preset, pinned: { t: 8 } }));
    assert.strictEqual(e.params.t, 8);
    assert.strictEqual(e.params.sm, 'tensor');
    assert.deepStrictEqual(e.emits, {
      pins: { t: 4, sm: 'tensor' },
      flags: [
        { flag: '--jinja', value: null },
        { flag: '-np', value: '2' },
      ],
      env: { GGML_CUDA_P2P: '1' },
    });
    assert.strictEqual(e.preset, 'x');
  });

  it('a shipped preset sets nothing beside its objective (#176)', () => {
    for (const id of PRESET_IDS) {
      const e = Result.getOrThrow(recommend({ ...input, software: NO_SOFTWARE, preset: shippedUse(id) }));
      assert.deepStrictEqual(e.emits, { pins: {}, flags: [], env: {} }, id);
    }
  });

  it('a preset that fails on this machine fails the estimate at its line (#176)', () => {
    const r = recommend({
      ...input,
      software: NO_SOFTWARE,
      preset: use('ub = 512 / count(gpus where backend == "Nope")'),
    });
    assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure.diagnostics, (d) => [d.line, d.message]) : [], [
      [2, 'division by zero'],
    ]);
    const pin = recommend({ ...input, software: NO_SOFTWARE, preset: use('pin t = count(gpus) - 99') });
    assert.match(Result.isFailure(pin) ? (pin.failure.diagnostics[0]?.message ?? '') : '', /^t: /);
  });

  it('what resolved is kept beside what did not (#176)', () => {
    const e = evaluatePreset({
      ...input,
      software: NO_SOFTWARE,
      preset: use('ub = 1024\nflag "--alias" = 1 / (estimate.ctx - estimate.ctx)\nscore = tg * count(gpus)'),
    });
    assert.strictEqual(e.objective?.ub, 1024);
    assert.deepStrictEqual(e.pins, {});
    assert.isNull(e.estimate);
    assert.strictEqual(e.score, `tg * ${cards}`);
    assert.deepStrictEqual(
      Arr.map(e.diagnostics, (d) => d.message),
      ['division by zero'],
    );
  });

  it('the evaluation keeps the machine and the estimate the flags failed around (#193)', () => {
    const machine = presetContext({ hw: input.hw, model: input.model, software: NO_SOFTWARE });
    const e = evaluatePreset({
      ...input,
      software: NO_SOFTWARE,
      preset: use('ub = 1024\nflag "--alias" = 1 / (estimate.ctx - estimate.ctx)'),
    });
    assert.isNull(e.estimate);
    assert.isNumber(e.around?.ctx);
    assert.deepStrictEqual(e.machine, machine);
    const pins = evaluatePreset({ ...input, software: NO_SOFTWARE, preset: use('pin t = count(gpus) - 99') });
    assert.isNull(pins.around);
    assert.deepStrictEqual(pins.machine, machine);
  });

  it('an imported preset that sets a flag or a variable the list does not name is refused when it is evaluated (#176)', () => {
    for (const body of ['flag "--temp" = 0.5', 'env "CUDA_VISIBLE_DEVICES" = "0"']) {
      const held = evaluatePreset({ ...input, software: NO_SOFTWARE, preset: use(body, true) });
      assert.strictEqual(held.refusals.length, 1);
      assert.isNull(held.estimate);
      assert.isTrue(Result.isFailure(recommend({ ...input, software: NO_SOFTWARE, preset: use(body, true) })));
      assert.isTrue(Result.isSuccess(recommend({ ...input, software: NO_SOFTWARE, preset: use(body) })));
    }
  });

  it('an imported preset whose value leaves the list is refused when it is evaluated (#176)', () => {
    const body = 'flag "--threads-batch" = cpu.logicalThreads * 1000';
    const r = recommend({ ...input, software: NO_SOFTWARE, preset: use(body, true) });
    assert.match(
      Result.isFailure(r) ? (r.failure.refusals[0]?.message ?? '') : '',
      /^--threads-batch: expected an integer from 1 to 1024, got “/,
    );
    assert.isTrue(Result.isSuccess(recommend({ ...input, software: NO_SOFTWARE, preset: use(body) })));
  });
});
