// Contexts of the tests, as plain literals: the development machine with a MoE model, a machine without a device and
// one with the host only.
import type { PresetContext } from '../context.ts';

const GiB = 1024 ** 3;

type Device = PresetContext['devices'][number];
type Link = Pick<Device, 'pcieGen' | 'pcieWidth' | 'pcieGenMax' | 'pcieWidthMax' | 'p2p'>;
const UNREAD: Link = { pcieGen: null, pcieWidth: null, pcieGenMax: null, pcieWidthMax: null, p2p: null };

const device = (id: string, name: string, totalMib: number, role: Device['role'], link = UNREAD): Device => ({
  id,
  name,
  backend: id.replace(/\d+$/, ''),
  totalMib,
  freeMib: totalMib,
  otherUsedMib: 0,
  budgetMib: role === 'gpu' ? totalMib - 512 : 0,
  role,
  ...link,
});

/** The cards of `hw3()` (two CUDA cards, their Vulkan copies, the iGPU, an AMD card, the host): NVML reads the CUDA cards. */
const DEVICES: ReadonlyArray<Device> = [
  device('CUDA0', 'NVIDIA GeForce RTX 5070 Ti', 15933, 'gpu', {
    pcieGen: 5,
    pcieWidth: 16,
    pcieGenMax: 5,
    pcieWidthMax: 16,
    p2p: true,
  }),
  // An idle card in a slot of 8 lanes: its link runs below what the card allows
  device('CUDA1', 'NVIDIA GeForce RTX 5060 Ti', 15941, 'gpu', {
    pcieGen: 4,
    pcieWidth: 8,
    pcieGenMax: 5,
    pcieWidthMax: 16,
    p2p: true,
  }),
  device('Vulkan0', 'AMD Ryzen 5 9600X 6-Core Processor (RADV RAPHAEL_MENDOCINO)', 32103, 'integrated'),
  device('Vulkan1', 'NVIDIA GeForce RTX 5070 Ti', 16303, 'duplicate'),
  device('Vulkan2', 'NVIDIA GeForce RTX 5060 Ti', 16311, 'duplicate'),
  device('Vulkan3', 'AMD Radeon RX 9070 XT (RADV GFX1201)', 16304, 'gpu'),
  device('BLAS', 'OpenBLAS', 0, 'host'),
];

/** The development machine and a 30B MoE model, with an estimate that sets no flag. */
export const CONTEXT: PresetContext = {
  devices: DEVICES,
  gpus: DEVICES.filter((d) => d.role === 'gpu'),
  cpu: { model: 'AMD Ryzen 5 9600X', physicalCores: 6, logicalThreads: 12, numaNodes: 1, flags: ['avx2', 'avx512f'] },
  ram: { totalBytes: 61 * GiB, availableBytes: 55 * GiB },
  model: {
    name: 'Qwen3-30B-A3B-Q4_K_M',
    arch: 'qwen3moe',
    quant: 'Q4_K_M',
    params: 30_532_122_624,
    fileBytes: 18_556_686_336,
    contextLength: 262_144,
    blockCount: 48,
    embeddingLength: 2048,
    vocabSize: 151_936,
    expertCount: 128,
    expertUsedCount: 8,
    nextnLayers: 0,
    moe: true,
    recurrent: false,
    headCount: 32,
    headCountKv: [4],
    keyLength: 128,
    valueLength: 128,
    fullAttentionInterval: null,
    slidingWindow: null,
    swaPattern: null,
  },
  software: {
    build: 12119,
    commit: '6f1e65437',
    backends: ['CUDA', 'Vulkan', 'BLAS'],
    flags: ['--jinja', '-fa', '--flash-attn', '--numa'],
    version: '1.0.0',
  },
  estimate: {
    ok: true,
    ctx: 32768,
    ncmoe: 0,
    ub: 0,
    t: 0,
    b: 0,
    ramOverflowBytes: 0,
    kv: 'q8_0',
    dev: [],
    verdict: 'fits',
  },
};

/** A machine without any device. */
export const NO_GPU: PresetContext = { ...CONTEXT, devices: [], gpus: [] };

/** A machine with the host only (BLAS). */
export const HOST_ONLY: PresetContext = { ...CONTEXT, devices: DEVICES.filter((d) => d.role === 'host'), gpus: [] };
