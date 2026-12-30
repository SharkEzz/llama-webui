import { MiB, type MemoryGroup, type MemoryKind, type MemoryMap, type MemoryStep } from '@llama-webui/shared';

/* A memory map for the tests: a small MoE model over two cards and the RAM, with the proportions of a real one. */

const group = (layer: number | null, kind: MemoryKind, mib: number, tensors = 1): MemoryGroup => ({
  layer,
  kind,
  bytes: mib * MiB,
  tensors,
});

const layer = (n: number) => [
  group(n, 'norm', 8, 10),
  group(n, 'attention', 30, 6),
  group(n, 'ffn', 5, 5),
  group(n, 'experts', 557, 3),
];

const device = (name: string, busId: string | null, groups: MemoryGroup[], computeMib: number, gapMib = 0) => {
  const sum = (cache: boolean) => groups.filter((g) => (g.kind === 'kv') === cache).reduce((n, g) => n + g.bytes, 0);
  return {
    buffer: {
      device: name,
      busId,
      modelBytes: sum(false) + gapMib * MiB,
      kvBytes: sum(true),
      computeBytes: computeMib * MiB,
    },
    groups,
    gapBytes: gapMib * MiB,
  };
};

export const BUS_0 = '0000:01:00.0';
export const BUS_1 = '0000:03:00.0';

/** Layers 0 and 1 on CUDA0, 2 and 3 on CUDA1, the embeddings in RAM; layer 1 has its experts in RAM too. */
export function memoryMap(): MemoryMap {
  const inLayer = (name: string, n: number, experts = name): MemoryStep[] => [
    { device: name, layer: n, kind: 'norm' },
    { device: name, layer: n, kind: 'attention' },
    { device: name, layer: n, kind: 'kv' },
    { device: experts, layer: n, kind: 'experts' },
    { device: name, layer: n, kind: 'ffn' },
  ];
  return {
    model: 'Test-MoE',
    layers: 4,
    source: 'dry-run',
    estimated: false,
    devices: [
      device('Host', null, [group(null, 'embedding', 300), group(1, 'experts', 557, 3)], 40),
      device(
        'CUDA0',
        BUS_0,
        [...layer(0), ...layer(1).filter((g) => g.kind !== 'experts'), group(0, 'kv', 80, 0), group(1, 'kv', 80, 0)],
        200,
      ),
      device(
        'CUDA1',
        BUS_1,
        [group(null, 'output', 500), ...layer(2), ...layer(3), group(2, 'kv', 80, 0), group(3, 'kv', 80, 0)],
        200,
        20,
      ),
    ],
    steps: [
      { device: 'Host', layer: null, kind: 'embedding' },
      ...inLayer('CUDA0', 0),
      ...inLayer('CUDA0', 1, 'Host'),
      ...inLayer('CUDA1', 2),
      ...inLayer('CUDA1', 3),
      { device: 'CUDA1', layer: null, kind: 'output' },
    ],
  };
}
