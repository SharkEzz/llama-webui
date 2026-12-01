import { assert, describe, it } from '@effect/vitest';
import { PresetContext } from '@llama-webui/presets';
import { Array as Arr, Option, Result, Schema, Struct } from 'effect';
import { fakeModel, hw3 } from '../testing/tuning.ts';
import { budgetBytes } from './memory.ts';
import { presetContext } from './presetContext.ts';

const MiB = 1024 ** 2;

describe('presetContext', () => {
  it('a device carries its role and its budget, and gpus keeps the dedicated cards', () => {
    const c = presetContext({ hw: hw3(), model: fakeModel() });
    assert.deepStrictEqual(
      Arr.map(c.devices, (d) => d.role),
      ['gpu', 'gpu', 'integrated', 'duplicate', 'duplicate', 'gpu', 'host'],
    );
    assert.deepStrictEqual(
      Arr.map(c.gpus, (d) => d.id),
      ['CUDA0', 'CUDA1', 'Vulkan3'],
    );
    const first = Option.getOrThrow(Arr.head(hw3().devices));
    assert.strictEqual(c.devices[0]?.budgetMib, budgetBytes(first) / MiB);
    assert.strictEqual(c.devices[0]?.otherUsedMib, 0);
    const busy = presetContext({
      hw: { ...hw3(), devices: Arr.map(hw3().devices, (d) => ({ ...d, otherUsedMib: 1024 })) },
      model: fakeModel(),
    });
    assert.strictEqual(busy.devices[0]?.otherUsedMib, 1024);
  });

  it('the model is a MoE when it has expert tensors, and the context decodes with its schema', () => {
    const c = presetContext({ hw: hw3(), model: fakeModel({ experts: 128 }) });
    assert.isTrue(c.model.moe);
    assert.isFalse(presetContext({ hw: hw3(), model: fakeModel() }).model.moe);
    assert.deepStrictEqual(
      [c.cpu.physicalCores, c.ram.availableBytes, c.model.blockCount, c.model.expertCount],
      [6, 55 * 1024 ** 3, 48, 128],
    );
    const Stage1 = PresetContext.mapFields(Struct.omit(['estimate']));
    assert.isTrue(Result.isSuccess(Schema.decodeResult(Stage1)(c)));
  });
});
