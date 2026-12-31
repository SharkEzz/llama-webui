import type {
  BenchDevice,
  Check,
  CheckFamily,
  CheckState,
  CheckSummary,
  CpuInfo,
  DiskSpeed,
  Estimate,
  GpuSample,
  MemInfo,
} from '@llama-webui/shared';
import { fmtBytes, GiB } from '@llama-webui/shared';
import { Array as Arr, Option, Predicate, String as Str } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { locksMemory } from './estimate.ts';

/** What the checks read from the machine (`readSys`); every reading is tolerant. */
export interface SysReadings {
  /** scaling_governor of every core; empty when unreadable. */
  readonly governors: ReadonlyArray<string>;
  /** The bracketed value of transparent_hugepage/enabled; null when unreadable. */
  readonly thp: string | null;
  /** Soft "Max locked memory" of this process; Infinity = unlimited; null when unreadable. */
  readonly memlockLimitBytes: number | null;
  readonly swappiness: number | null;
  readonly cmdline: string;
  /** /sys/class/iommu has entries; null when the directory is unreadable. */
  readonly iommuActive: boolean | null;
  /** The default domain of each asked PCI device, by bus id: `identity` is passthrough, `DMA` or `DMA-FQ` is not. */
  readonly iommuTypes: Readonly<Record<string, string>>;
  readonly modules: ReadonlyArray<string>;
  /** Basenames of libggml-*.so next to the resolved binary. */
  readonly backendLibs: ReadonlyArray<string>;
  readonly driver: string | null;
  /** 12080 = 12.8 */
  readonly cudaDriver: number | null;
  /** Largest BAR of each asked PCI device (the VRAM aperture), by bus id. */
  readonly bar1Bytes: Readonly<Record<string, number>>;
  /** power_dpm_force_performance_level of each AMD card, by bus id, with the file to write. */
  readonly amdDpm: Readonly<Record<string, { readonly level: string; readonly path: string }>>;
  /** The gfx target of each GPU the ROCm kernel driver (KFD) exposes, by bus id (`gfx1201`). */
  readonly amdGfx: Readonly<Record<string, string>>;
  /** The gfx targets `libggml-hip.so` was built for; null without one, empty when none is readable. */
  readonly hipTargets: ReadonlyArray<string> | null;
  /** ms of the last commit of the git checkout holding the binary; null when there is none. */
  readonly buildDate: number | null;
  /** Last "system_info:" log line. */
  readonly systemInfo: string | null;
  /** The logs say the driver is too old for the CUDA runtime of the build. */
  readonly cudaDriverError: boolean;
  readonly modelDisk: { readonly rotational: boolean | null; readonly fsType: string | null } | null;
}

/**
 * The generic target that runs code built for `gfx` (clang's `gfx*-generic`), when there is one: gfx1201 → gfx12-generic,
 * gfx1036 → gfx10-3-generic.
 */
export const genericOf = (gfx: string): string | null => {
  if (/^gfx12[0-9a-f]{2}$/.test(gfx)) return 'gfx12-generic';
  if (/^gfx11[0-9a-f]{2}$/.test(gfx)) return 'gfx11-generic';
  if (/^gfx103[0-9a-f]$/.test(gfx)) return 'gfx10-3-generic';
  if (/^gfx101[0-9a-f]$/.test(gfx)) return 'gfx10-1-generic';
  if (/^gfx9(4[0-9a-f]|50)$/.test(gfx)) return 'gfx9-4-generic';
  if (/^gfx90[0-9c]$/.test(gfx)) return 'gfx9-generic';
  return null;
};

export interface CheckContext {
  readonly readings: SysReadings;
  readonly gpus: ReadonlyArray<GpuSample>;
  /** Bus ids of the cards llama-server will run on. */
  readonly retainedBusIds: ReadonlyArray<string>;
  readonly devices: ReadonlyArray<BenchDevice>;
  readonly cpu: CpuInfo;
  readonly model: ModelInfo | null;
  readonly estimate: Estimate | null;
  readonly mem: MemInfo | null;
  /** Latest sequential-read measurement of the model's disk. */
  readonly diskSpeed: DiskSpeed | null;
  readonly now: number;
}

/** Below this, a model that spills out of RAM is bound by the disk. */
const DISK_OK_BPS = 2 * GiB;

const NA = 'not applicable (card ignored)';
/** Below this GPU use, a card counts as idle: its PCIe link may be trained down (power saving). */
const IDLE_UTIL_PCT = 10;
const OLD_BUILD_MS = 60 * 86400_000;
const NETWORK_FS = /^(nfs|nfs4|cifs|smb3?|fuse|sshfs|9p|afs|ceph|glusterfs)/;

const pcieLabel = (gen: number | null | undefined, width: number | null | undefined): string =>
  `x${width ?? '?'} Gen${gen ?? '?'}`;

const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * The fixed parts of a check, then one of its outcomes: `check('warn', detail, { command, persistence })`. The keys
 * keep the order of the `Check` schema.
 */
const checkOf =
  (family: CheckFamily, id: string, label: string, impact: string) =>
  (state: CheckState, detail: string, more: Pick<Check, 'command' | 'persistence'> = {}): Check => ({
    id,
    family,
    label,
    state,
    detail,
    ...more,
    impact,
  });

/** The PCIe link of a card: unknown until measured under load, a warning below its maximum. */
const pcieCheck = (family: CheckFamily, g: GpuSample): Check => {
  const check = checkOf(
    family,
    `${family}.pcie.${g.busId}`,
    `PCIe link ${g.name}`,
    'slower loading and CPU↔GPU offload',
  );
  const { pcieGen: gen, pcieWidth: width, pcieGenMax: genMax, pcieWidthMax: widthMax } = g;
  if (Predicate.isNullish(genMax) || Predicate.isNullish(widthMax)) return check('unknown', 'unknown PCIe link');
  if (Predicate.isNullish(gen) || Predicate.isNullish(width))
    return check('unknown', 'measured under load: start the server first');
  const below = gen < genMax || width < widthMax;
  // An idle link trains down to save power (ASPM): below its maximum, it only says something under load (#36).
  if (below && (g.utilPct ?? 0) < IDLE_UTIL_PCT)
    return check(
      'unknown',
      `${pcieLabel(gen, width)} while idle (max ${pcieLabel(genMax, widthMax)}): measured under load`,
    );
  if (below)
    return check(
      'warn',
      `${pcieLabel(gen, width)} (max ${pcieLabel(genMax, widthMax)}): check the slot, riser or BIOS`,
      { persistence: 'permanent' },
    );
  return check('ok', `${pcieLabel(gen, width)} (max ${pcieLabel(genMax, widthMax)})`);
};

/** The model does not fit on the cards: part of it stays in RAM (a partial offload or MoE experts on the CPU). */
const spillsOver = (estimate: Estimate | null): boolean =>
  estimate?.ok === true &&
  (estimate.params.ngl !== 'all' || (estimate.params.ncmoe !== undefined && estimate.params.ncmoe !== 0));

/** llama-server runs on this card: a card left out of the estimate gets `na` for its own checks. */
const isRetained = (ctx: CheckContext, bus: string): boolean => Arr.contains(ctx.retainedBusIds, bus);

// NVIDIA

/** `smiId` names the card for nvidia-smi. */
const persistenceCheck = (g: GpuSample, on: boolean, smiId: string): Check => {
  const check = checkOf(
    'nvidia',
    `nvidia.persistence.${g.busId}`,
    `Persistence ${g.name}`,
    'slower first load and card wake-up',
  );
  if (!on) return check('na', NA);
  if (Predicate.isNullish(g.persistence)) return check('unknown', 'not reported by NVML');
  if (g.persistence) return check('ok', 'enabled');
  return check('warn', 'disabled', { command: `sudo nvidia-smi -i ${smiId} -pm 1`, persistence: 'session' });
};

const powerLimitCheck = (g: GpuSample, on: boolean, smiId: string): Check => {
  const check = checkOf('nvidia', `nvidia.powerlimit.${g.busId}`, `Power limit ${g.name}`, 'clocks capped under load');
  const { powerLimitW: limit, powerDefaultLimitW: byDefault } = g;
  if (!on) return check('na', NA);
  if (Predicate.isNullish(limit) || Predicate.isNullish(byDefault)) return check('unknown', 'unknown limit');
  if (limit < byDefault - 1)
    return check('warn', `${Math.round(limit)} W, default ${Math.round(byDefault)} W`, {
      command: `sudo nvidia-smi -i ${smiId} -pl ${Math.round(byDefault)}`,
      persistence: 'session',
    });
  return check('ok', `${Math.round(limit)} W (default)`);
};

/** `bar` is the card's largest BAR (the VRAM aperture). */
const rebarCheck = (g: GpuSample, bar: number | undefined): Check => {
  const check = checkOf(
    'nvidia',
    `nvidia.rebar.${g.busId}`,
    `Resizable BAR ${g.name}`,
    'host→VRAM transfers through a 256 MiB window',
  );
  if (bar === undefined || g.vramTotalBytes <= 0) return check('unknown', 'unknown BAR1 size');
  if (bar < g.vramTotalBytes)
    return check(
      'warn',
      `BAR1 ${fmtBytes(bar)} < VRAM ${fmtBytes(g.vramTotalBytes)}: enable Resizable BAR / Above 4G decoding in the BIOS`,
      { persistence: 'permanent' },
    );
  return check('ok', `BAR1 ${fmtBytes(bar)}`);
};

const nvidiaDriverCheck = (r: SysReadings): Check => {
  const check = checkOf('nvidia', 'nvidia.driver', 'NVIDIA driver', 'the build’s CUDA backend fails to start');
  const cuda =
    r.cudaDriver === null ? '' : `, CUDA ${Math.floor(r.cudaDriver / 1000)}.${Math.floor((r.cudaDriver % 1000) / 10)}`;
  if (r.cudaDriverError)
    return check('warn', `too old for the build’s CUDA (driver ${r.driver ?? '?'}${cuda}): update the driver`, {
      persistence: 'permanent',
    });
  if (r.driver === null) return check('unknown', 'unknown version');
  return check('ok', `driver ${r.driver}${cuda}`);
};

const uvmCheck = (modules: ReadonlyArray<string>): Check => {
  const check = checkOf('nvidia', 'nvidia.uvm', 'Module nvidia_uvm', 'CUDA fails to initialize');
  if (!Arr.isReadonlyArrayNonEmpty(modules)) return check('unknown', '/proc/modules unreadable');
  if (Arr.contains(modules, 'nvidia_uvm')) return check('ok', 'loaded');
  return check('warn', 'missing', { command: 'sudo modprobe nvidia_uvm', persistence: 'session' });
};

/** Each NVIDIA card (persistence, power limit, PCIe link, resizable BAR), then the driver and nvidia_uvm. */
const nvidiaChecks = (ctx: CheckContext, nvidia: ReadonlyArray<GpuSample>): Array<Check> => [
  ...Arr.flatMap(nvidia, (g) => {
    const on = isRetained(ctx, g.busId);
    // nvidia-smi's own index need not match ours (sorted by bus id): the UUID names the card unambiguously.
    const smiId = Str.startsWith('nvidia:')(g.key) ? Str.slice('nvidia:'.length)(g.key) : g.busId;
    return [
      persistenceCheck(g, on, smiId),
      powerLimitCheck(g, on, smiId),
      pcieCheck('nvidia', g),
      rebarCheck(g, ctx.readings.bar1Bytes[g.busId]),
    ];
  }),
  nvidiaDriverCheck(ctx.readings),
  uvmCheck(ctx.readings.modules),
];

// AMD

const dpmCheck = (g: GpuSample, on: boolean, dpm: SysReadings['amdDpm'][string] | undefined): Check => {
  const check = checkOf('amd', `amd.dpm.${g.busId}`, `DPM level ${g.name}`, 'clocks fluctuate under load');
  if (!on) return check('na', NA);
  if (dpm === undefined) return check('unknown', 'power_dpm_force_performance_level unreadable');
  if (dpm.level === 'auto')
    return check('warn', 'auto', { command: `echo high | sudo tee ${dpm.path}`, persistence: 'session' });
  return check('ok', dpm.level);
};

/** `anyOn`: llama-server runs on at least one AMD card. */
const hipCheck = (anyOn: boolean, backendLibs: ReadonlyArray<string>): Check => {
  const check = checkOf('amd', 'amd.hip', 'Backend ROCm/HIP', 'the AMD card runs on Vulkan, slower');
  if (!anyOn) return check('na', NA);
  if (!Arr.isReadonlyArrayNonEmpty(backendLibs)) return check('unknown', 'build libraries not found');
  if (Arr.some(backendLibs, Str.startsWith('libggml-hip'))) return check('ok', 'present');
  return check('warn', 'missing: rebuild llama.cpp with -DGGML_HIP=ON, otherwise Vulkan', { persistence: 'permanent' });
};

/** `gfx`: the card's target as ROCm sees it; `hipTargets`: those the build was made for. */
const rocmTargetCheck = (
  g: GpuSample,
  on: boolean,
  gfx: string | undefined,
  hipTargets: ReadonlyArray<string> | null,
): Check => {
  const check = checkOf(
    'amd',
    `amd.rocm-gfx.${g.busId}`,
    `ROCm target ${g.name}`,
    'HIP cannot run on the card: llama-server fails, or falls back to Vulkan',
  );
  if (!on) return check('na', NA);
  if (gfx === undefined)
    return check('warn', 'not seen by ROCm (no KFD node): check the amdgpu driver and the render group', {
      persistence: 'permanent',
    });
  if (hipTargets === null) return check('unknown', `${gfx}: no HIP build to check`);
  if (!Arr.isReadonlyArrayNonEmpty(hipTargets))
    return check('unknown', `${gfx}: the targets of libggml-hip.so cannot be read`);
  if (Arr.some(hipTargets, (target) => target === gfx || target === genericOf(gfx)))
    return check('ok', `${gfx}, in the build`);
  return check(
    'warn',
    `${gfx} not in the build (${Arr.join(hipTargets, ', ')}): rebuild with -DAMDGPU_TARGETS=${gfx}, or set HSA_OVERRIDE_GFX_VERSION`,
    { persistence: 'permanent' },
  );
};

/** Each AMD card (DPM level, PCIe link), the HIP backend, then the ROCm target of each card. */
const amdChecks = (ctx: CheckContext, amd: ReadonlyArray<GpuSample>): Array<Check> => {
  const r = ctx.readings;
  return [
    ...Arr.flatMap(amd, (g) => [dpmCheck(g, isRetained(ctx, g.busId), r.amdDpm[g.busId]), pcieCheck('amd', g)]),
    hipCheck(
      Arr.some(amd, (g) => isRetained(ctx, g.busId)),
      r.backendLibs,
    ),
    ...Arr.map(amd, (g) => rocmTargetCheck(g, isRetained(ctx, g.busId), r.amdGfx[g.busId], r.hipTargets)),
  ];
};

// CPU and memory

const governorCheck = (governors: ReadonlyArray<string>): Check => {
  const check = checkOf('cpu', 'cpu.governor', 'CPU governor', 'slower prompt processing and CPU offload');
  const bad = Arr.head(Arr.filter(governors, (g) => g !== 'performance'));
  if (!Arr.isReadonlyArrayNonEmpty(governors)) return check('unknown', 'cpufreq unreadable');
  if (Option.isNone(bad)) return check('ok', 'performance');
  return check('warn', bad.value, {
    command: 'echo performance | sudo tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor',
    persistence: 'session',
  });
};

const thpCheck = (thp: string | null): Check => {
  const check = checkOf('cpu', 'cpu.thp', 'Transparent hugepages', 'slower access to weights in RAM');
  if (thp === null) return check('unknown', 'unreadable');
  if (thp === 'never')
    return check('warn', 'never; permanent: transparent_hugepage=madvise on the kernel cmdline', {
      command: 'echo madvise | sudo tee /sys/kernel/mm/transparent_hugepage/enabled',
      persistence: 'session',
    });
  return check('ok', thp);
};

/** Only when the estimate locks the model in memory (`--load-mode mmap+mlock`). */
const memlockCheck = (ctx: CheckContext): Check => {
  const check = checkOf('cpu', 'cpu.memlock', 'memlock limit', '--load-mode mmap+mlock fails, weights can be evicted');
  const limit = ctx.readings.memlockLimitBytes;
  const need = ctx.model?.fileBytes ?? 0;
  if (ctx.estimate === null || !locksMemory(ctx.estimate.serverArgs))
    return check('ok', '--load-mode mmap+mlock not recommended here');
  if (limit === null) return check('unknown', 'unreadable');
  if (limit < need)
    return check('warn', `${fmtBytes(limit)} < model ${fmtBytes(need)}; permanent: /etc/security/limits.conf`, {
      command: 'ulimit -l unlimited',
      persistence: 'session',
    });
  return check('ok', limit === Number.POSITIVE_INFINITY ? 'unlimited' : fmtBytes(limit));
};

const swappinessCheck = (swappiness: number | null, overflow: boolean): Check => {
  const check = checkOf('cpu', 'cpu.swappiness', 'vm.swappiness', 'weights in RAM get swapped out');
  if (swappiness === null) return check('unknown', 'unreadable');
  if (overflow && swappiness > 10)
    return check('warn', `${swappiness} while the model spills into RAM; permanent: /etc/sysctl.d/`, {
      command: 'sudo sysctl vm.swappiness=10',
      persistence: 'session',
    });
  return check('ok', String(swappiness));
};

const numaCheck = (ctx: CheckContext): Check => {
  const check = checkOf('cpu', 'cpu.numa', 'NUMA nodes', 'remote memory accesses');
  const nodes = ctx.cpu.numaNodes;
  if (nodes <= 1) return check('ok', 'single node');
  if (ctx.estimate !== null && Arr.contains(ctx.estimate.serverArgs, '--numa'))
    return check('ok', `${nodes} nodes, --numa distribute recommended`);
  return check('warn', `${nodes} nodes without --numa: add --numa distribute to the profile`, {
    persistence: 'permanent',
  });
};

/** CPU and memory: governor, transparent hugepages, memlock, swappiness, NUMA. */
const cpuChecks = (ctx: CheckContext, overflow: boolean): Array<Check> => [
  governorCheck(ctx.readings.governors),
  thpCheck(ctx.readings.thp),
  memlockCheck(ctx),
  swappinessCheck(ctx.readings.swappiness, overflow),
  numaCheck(ctx),
];

// The llama.cpp build

const cudaBuildCheck = (ctx: CheckContext, hasNvidia: boolean): Check => {
  const check = checkOf('build', 'build.cuda', 'Backend CUDA', 'NVIDIA cards go unused');
  const libs = ctx.readings.backendLibs;
  if (Arr.some(ctx.devices, (d) => d.backend === 'CUDA')) return check('ok', 'present');
  if (!hasNvidia) return check('ok', 'no NVIDIA card');
  if (!Arr.isReadonlyArrayNonEmpty(libs)) return check('unknown', 'build libraries not found');
  if (Arr.some(libs, Str.startsWith('libggml-cuda'))) return check('ok', 'present');
  return check('warn', 'missing: rebuild llama.cpp with -DGGML_CUDA=ON', { persistence: 'permanent' });
};

/** The AVX2 and AVX512 the CPU has, against the `system_info` line of the server's logs. */
const simdCheck = (ctx: CheckContext): Check => {
  const check = checkOf('build', 'build.simd', 'Build SIMD instructions', 'slower CPU compute');
  const want = Arr.filter(['AVX2', 'AVX512'], (f) => Arr.contains(ctx.cpu.flags, f === 'AVX2' ? 'avx2' : 'avx512f'));
  const info = ctx.readings.systemInfo;
  if (info === null) return check('unknown', 'no system_info in the logs: start the server first');
  const missing = Arr.filter(want, (f) => !new RegExp(`\\b${f} = 1\\b`).test(info));
  if (!Arr.isArrayNonEmpty(missing)) return check('ok', Arr.isArrayNonEmpty(want) ? Arr.join(want, ', ') : 'none');
  return check('warn', `${Arr.join(missing, ', ')} available but unused: rebuild with -DGGML_NATIVE=ON`, {
    persistence: 'permanent',
  });
};

const buildAgeCheck = (buildDate: number | null, now: number): Check => {
  const check = checkOf('build', 'build.age', 'Build age', 'missing recent optimizations and fixes');
  if (buildDate === null) return check('unknown', 'unknown date (no git repository)');
  const age = Math.floor((now - buildDate) / 86400_000);
  if (now - buildDate > OLD_BUILD_MS)
    return check('warn', days(age), { command: 'git pull && cmake --build build', persistence: 'permanent' });
  return check('ok', days(age));
};

/** The llama.cpp build: CUDA backend, SIMD instructions, age. */
const buildChecks = (ctx: CheckContext, hasNvidia: boolean): Array<Check> => [
  cudaBuildCheck(ctx, hasNvidia),
  simdCheck(ctx),
  buildAgeCheck(ctx.readings.buildDate, ctx.now),
];

// Kernel and model disk

/**
 * Only matters between cards: a warning with two retained cards or more and no passthrough. Passthrough is what the kernel
 * says of the retained cards (a kernel can be built with it as its default), else what its command line asks for.
 */
const iommuCheck = (ctx: CheckContext): Check => {
  const check = checkOf('kernel', 'kernel.iommu', 'IOMMU', 'slower copies between cards');
  const { iommuActive: active, iommuTypes, cmdline } = ctx.readings;
  const asked = /\b(iommu=pt|amd_iommu=off|intel_iommu=off)\b/.test(cmdline);
  const pt =
    asked ||
    (Arr.isReadonlyArrayNonEmpty(ctx.retainedBusIds) &&
      Arr.every(ctx.retainedBusIds, (bus) => iommuTypes[bus] === 'identity'));
  if (active === null) return check('unknown', '/sys/class/iommu unreadable');
  if (!active || pt) return check('ok', active ? 'passthrough' : 'inactive');
  if (ctx.retainedBusIds.length < 2) return check('ok', 'active, single card');
  return check('warn', 'active without passthrough: add iommu=pt to the kernel cmdline (reboot)', {
    persistence: 'permanent',
  });
};

const diskCheck = (d: SysReadings['modelDisk']): Check => {
  const check = checkOf('kernel', 'kernel.disk', 'Model disk', 'slow loading');
  if (d === null) return check('unknown', 'unknown');
  if (d.rotational === true)
    return check('warn', 'spinning disk: move the model to a local SSD', { persistence: 'permanent' });
  if (d.fsType !== null && NETWORK_FS.test(d.fsType))
    return check('warn', `${d.fsType}: move the model to a local SSD`, { persistence: 'permanent' });
  return check('ok', `${d.fsType ?? '?'}${d.rotational === false ? ', SSD' : ''}`);
};

const diskSpeedCheck = (d: DiskSpeed | null, overflow: boolean): Check => {
  const check = checkOf(
    'kernel',
    'kernel.disk-speed',
    'Model disk bandwidth',
    'a model that spills out of RAM reads the disk on every token',
  );
  if (d === null) return check('unknown', 'not measured: “Measure disk” button');
  if (d.bytesPerSec < DISK_OK_BPS)
    return check(
      'warn',
      `sequential read ${fmtBytes(d.bytesPerSec)}/s${overflow ? ' while the model spills over' : ''}`,
    );
  return check('ok', `sequential read ${fmtBytes(d.bytesPerSec)}/s`);
};

const swapCheck = (mem: MemInfo | null, overflow: boolean): Check => {
  const check = checkOf('kernel', 'kernel.swap', 'Swap', 'stuttering generation');
  if (mem === null) return check('unknown', 'unknown memory');
  if (overflow && mem.swapUsedBytes > 0)
    return check(
      'warn',
      `${fmtBytes(mem.swapUsedBytes)} used while the model spills over: lower -c or raise --n-cpu-moe`,
    );
  return check('ok', mem.swapUsedBytes > 0 ? `${fmtBytes(mem.swapUsedBytes)} used` : 'unused');
};

/** Kernel and model disk: IOMMU, disk type, disk bandwidth, swap. */
const kernelChecks = (ctx: CheckContext, overflow: boolean): Array<Check> => [
  iommuCheck(ctx),
  diskCheck(ctx.readings.modelDisk),
  diskSpeedCheck(ctx.diskSpeed, overflow),
  swapCheck(ctx.mem, overflow),
];

/** The checks of the machine, in a fixed order: NVIDIA cards, AMD cards, CPU and memory, the build, kernel and disk. */
export const runChecks = (ctx: CheckContext): Array<Check> => {
  const overflow = spillsOver(ctx.estimate);
  const nvidia = Arr.filter(ctx.gpus, (g) => g.vendor === 'nvidia');
  const amd = Arr.filter(ctx.gpus, (g) => g.vendor === 'amd');
  return [
    ...(Arr.isArrayNonEmpty(nvidia) ? nvidiaChecks(ctx, nvidia) : []),
    ...(Arr.isArrayNonEmpty(amd) ? amdChecks(ctx, amd) : []),
    ...cpuChecks(ctx, overflow),
    ...buildChecks(ctx, Arr.isArrayNonEmpty(nvidia)),
    ...kernelChecks(ctx, overflow),
  ];
};

/** The number of checks in each state. */
export const summarize = (checks: ReadonlyArray<Check>): CheckSummary => ({
  warn: Arr.countBy(checks, (c) => c.state === 'warn'),
  ok: Arr.countBy(checks, (c) => c.state === 'ok'),
  unknown: Arr.countBy(checks, (c) => c.state === 'unknown'),
  na: Arr.countBy(checks, (c) => c.state === 'na'),
});
