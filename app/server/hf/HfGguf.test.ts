import { assert, describe, it } from '@effect/vitest';
import { GiB, MiB } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import { fakeModel } from '../testing/tuning.ts';
import { ggufInfo } from './HfGguf.ts';

describe('ggufInfo', () => {
  it('a per-layer embedding table above 4 GiB is read on demand: counted apart from what a load holds', () => {
    const table = fakeModel({ arch: 'qwen4exp', perLayerEmbedBytes: 11 * GiB });
    const info = ggufInfo(table, 'hub');
    assert.strictEqual(info.onDemandBytes, 11 * GiB);
    // The weights still tell the whole file.
    assert.strictEqual(info.weights.totalBytes, table.fileBytes);
  });

  it('a table of 4 GiB or less, or of an architecture that does not mark it, is loaded whole', () => {
    assert.strictEqual(ggufInfo(fakeModel({ arch: 'qwen4exp', perLayerEmbedBytes: 4 * GiB }), 'hub').onDemandBytes, 0);
    assert.strictEqual(ggufInfo(fakeModel({ arch: 'qwen3', perLayerEmbedBytes: 11 * GiB }), 'hub').onDemandBytes, 0);
    assert.strictEqual(ggufInfo(fakeModel(), 'disk').onDemandBytes, 0);
  });

  it('the Engram table of deepseek41 and hy_v4_flash follows the same rule', () => {
    for (const arch of ['gemma4', 'deepseek41', 'hy_v4_flash'])
      assert.strictEqual(ggufInfo(fakeModel({ arch, perLayerEmbedBytes: 5 * GiB }), 'hub').onDemandBytes, 5 * GiB);
  });

  it('the token embeddings and a per-layer table loaded whole stay in RAM whatever the offload', () => {
    // Without a table: the token embeddings alone.
    assert.strictEqual(ggufInfo(fakeModel({ embedBytes: 300 * MiB }), 'hub').hostBytes, 300 * MiB);
    // A table of 4 GiB or less is loaded whole, on the host.
    const small = fakeModel({ arch: 'qwen4exp', embedBytes: 300 * MiB, perLayerEmbedBytes: 2 * GiB });
    assert.strictEqual(ggufInfo(small, 'hub').hostBytes, 300 * MiB + 2 * GiB);
    // Read on demand, it is counted there and not here.
    const large = fakeModel({ arch: 'qwen4exp', embedBytes: 300 * MiB, perLayerEmbedBytes: 11 * GiB });
    assert.strictEqual(ggufInfo(large, 'hub').hostBytes, 300 * MiB);
    assert.strictEqual(ggufInfo(large, 'hub').onDemandBytes, 11 * GiB);
  });

  it("the KV cache is the one llama-server's defaults allocate: 4 slots, a micro-batch of 512", () => {
    // Muse-Glimmer 1.5 30B, as measured: 208 MiB at 4096 tokens, 747.5 MiB at 32768.
    const muse = {
      ...fakeModel({ layers: 52, contextLength: 32768 }),
      headCountKv: Arr.makeBy(52, () => 2),
      slidingWindow: 2048,
      swaLayers: Arr.makeBy(52, (i) => i % 4 !== 3),
    };
    const info = ggufInfo(muse, 'hub');
    assert.strictEqual(info.slots, 4);
    assert.deepStrictEqual(info.kv, [
      { ctx: 4096, bytes: 208 * MiB },
      { ctx: 32768, bytes: 747.5 * MiB },
    ]);
  });

  it('the recurrent state is the one of every slot', () => {
    const hybrid = { ...fakeModel({ layers: 4 }), recurrent: true, ssmStateBytesPerSeq: 10 * MiB };
    assert.strictEqual(ggufInfo(hybrid, 'hub').recurrentBytes, 40 * MiB);
    assert.strictEqual(ggufInfo(fakeModel(), 'hub').recurrentBytes, 0);
  });

  it('a projector has no KV cache', () => {
    assert.deepStrictEqual(ggufInfo({ ...fakeModel(), kind: 'mmproj' }, 'hub').kv, []);
  });
});
