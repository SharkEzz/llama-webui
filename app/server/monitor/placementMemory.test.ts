import type { ModelMemory, ModelPlacement } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import { describe, expect, test } from 'vitest';
import { completedBy, placementFromMemory } from './placementMemory.ts';

const sampleMemory: ModelMemory = {
  n_ctx: 8192,
  devices: [
    { kind: 'device', name: 'CUDA0', total: 24_000, free: 10_000, model: 12_000, context: 1500, compute: 500 },
    { kind: 'host', name: 'Host', model: 0, context: 0, compute: 200 },
    { kind: 'host', name: 'EmptyHost', model: 0, context: 0, compute: 0 },
  ],
};

describe('placementFromMemory', () => {
  test('keeps remote RPC buffers unmapped while still resolving a local Vulkan GPU', () => {
    const placement = placementFromMemory({
      memory: {
        n_ctx: 8192,
        devices: [
          { kind: 'device', name: 'RPC0', model: 12_000, context: 1500, compute: 500 },
          { kind: 'device', name: 'Vulkan0', model: 4000, context: 500, compute: 250 },
        ],
      },
      gpus: [{ busId: '0000:01:00.0', vendor: 'amd' }],
    });
    expect(Arr.map(placement?.buffers ?? [], ({ device, busId }) => ({ device, busId }))).toEqual([
      { device: 'RPC0', busId: null },
      { device: 'Vulkan0', busId: '0000:01:00.0' },
    ]);
  });

  test('converts non-zero devices to PlacementBuffers and matches an unambiguous single GPU', () => {
    const p = placementFromMemory({
      memory: sampleMemory,
      gpus: [{ busId: '0000:01:00.0', vendor: 'nvidia' }],
    });
    expect(p).toEqual({
      launchSeq: 0,
      layers: null,
      source: 'sse',
      buffers: [
        { device: 'CUDA0', busId: '0000:01:00.0', modelBytes: 12_000, kvBytes: 1500, computeBytes: 500 },
        { device: 'Host', busId: null, modelBytes: 0, kvBytes: 0, computeBytes: 200 },
      ],
    });
  });

  test('never guesses busId across multiple GPUs of the same vendor, but uses log busIds when present', () => {
    const gpus = [
      { busId: '0000:01:00.0', vendor: 'nvidia' as const },
      { busId: '0000:02:00.0', vendor: 'nvidia' as const },
    ];
    const withoutLogs = placementFromMemory({ memory: sampleMemory, gpus });
    expect(withoutLogs?.buffers[0]?.busId).toBeNull();

    const withLogs = placementFromMemory({
      memory: sampleMemory,
      gpus,
      busIds: new Map([['CUDA0', '0000:02:00.0']]),
      launchSeq: 4,
      layers: { offloaded: 49, total: 49 },
      p2p: 'active',
    });
    expect(withLogs).toEqual({
      launchSeq: 4,
      layers: { offloaded: 49, total: 49 },
      p2p: 'active',
      source: 'sse',
      buffers: [
        { device: 'CUDA0', busId: '0000:02:00.0', modelBytes: 12_000, kvBytes: 1500, computeBytes: 500 },
        { device: 'Host', busId: null, modelBytes: 0, kvBytes: 0, computeBytes: 200 },
      ],
    });
  });

  test('returns null when every device reports zero bytes', () => {
    expect(
      placementFromMemory({
        memory: { n_ctx: 4096, devices: [{ kind: 'host', name: 'Host', model: 0, context: 0, compute: 0 }] },
      }),
    ).toBeNull();
  });
});

describe('completedBy', () => {
  const MiB = 1024 ** 2;
  const logged = (o: Partial<ModelPlacement['buffers'][number]> = {}): ModelPlacement => ({
    launchSeq: 1,
    layers: { offloaded: 42, total: 42 },
    buffers: [
      { device: 'CUDA0', busId: null, modelBytes: 1000 * MiB, kvBytes: 100 * MiB, computeBytes: 50 * MiB, ...o },
    ],
  });
  const reported = (context: number): ModelMemory => ({
    n_ctx: 8192,
    devices: [{ kind: 'device', name: 'CUDA0', model: 1000.004 * MiB, context: context * MiB, compute: 50 * MiB }],
  });

  test('adds what the logs did not give, and keeps the logged sizes when both agree to the rounding', () => {
    expect(completedBy({ placement: logged(), memory: reported(100) })).toEqual(logged());
    expect(completedBy({ placement: logged(), memory: reported(140) })).toEqual(logged({ kvBytes: 140 * MiB }));
  });

  test('keeps the larger logged size: the report leaves the draft and the MTP contexts out', () => {
    const p = logged({ kvBytes: 300 * MiB, draftBytes: 400 * MiB });
    expect(completedBy({ placement: p, memory: reported(100) })).toEqual(p);
  });

  test('an MTP context is compared apart: the report completes the main context, and the MTP is added back', () => {
    const p = logged({ kvBytes: 300 * MiB, computeBytes: 90 * MiB });
    const beside = new Map([['CUDA0', { kvBytes: 200 * MiB, computeBytes: 60 * MiB }]]);
    expect(completedBy({ placement: p, beside, memory: reported(140) })).toEqual(
      logged({ kvBytes: 340 * MiB, computeBytes: 110 * MiB }),
    );
    // Both agree on the main context: the logged sizes stand.
    expect(completedBy({ placement: logged({ kvBytes: 300 * MiB }), beside, memory: reported(100) }).buffers).toEqual(
      logged({ kvBytes: 300 * MiB, computeBytes: 110 * MiB }).buffers,
    );
  });

  test('the report counts the MoE cache with the context: it is not added to the KV cache', () => {
    const p = logged({ moeCacheBytes: 512 * MiB });
    expect(completedBy({ placement: p, memory: reported(612) })).toEqual(p);
  });

  test('leaves the estimate of -sm tensor and a device the report does not name as they are', () => {
    const estimated = logged({ estimated: true });
    expect(completedBy({ placement: estimated, memory: reported(500) })).toEqual(estimated);
    const other = logged({ device: 'ROCm0' });
    expect(completedBy({ placement: other, memory: reported(500) })).toEqual(other);
  });
});
