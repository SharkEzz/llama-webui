import type {
  BenchDevice,
  Check,
  CheckFamily,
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

/** The PCIe link of a card: unknown until measured under load, a warning below its maximum. */
const pcieCheck = (family: CheckFamily, g: GpuSample): Check => {
  const id = `${family}.pcie.${g.busId}`;
  const label = `PCIe link ${g.name}`;
  const impact = 'slower loading and CPU↔GPU offload';
  const { pcieGen: gen, pcieWidth: width, pcieGenMax: genMax, pcieWidthMax: widthMax } = g;
  if (Predicate.isNullish(genMax) || Predicate.isNullish(widthMax))
    return { id, family, label, state: 'unknown', detail: 'unknown PCIe link', impact };
  if (Predicate.isNullish(gen) || Predicate.isNullish(width))
    return { id, family, label, state: 'unknown', detail: 'measured under load: start the server first', impact };
  const below = gen < genMax || width < widthMax;
  // An idle link trains down to save power (ASPM): below its maximum, it only says something under load (#36).
  if (below && (g.utilPct ?? 0) < IDLE_UTIL_PCT)
    return {
      id,
      family,
      label,
      state: 'unknown',
      detail: `${pcieLabel(gen, width)} while idle (max ${pcieLabel(genMax, widthMax)}): measured under load`,
      impact,
    };
  return {
    id,
    family,
    label,
    state: below ? 'warn' : 'ok',
    detail: `${pcieLabel(gen, width)} (max ${pcieLabel(genMax, widthMax)})${below ? ': check the slot, riser or BIOS' : ''}`,
    ...(below ? { persistence: 'permanent' as const } : {}),
    impact,
  };
};

/** The model does not fit on the cards: part of it stays in RAM (a partial offload or MoE experts on the CPU). */
const spillsOver = (estimate: Estimate | null): boolean =>
  estimate?.ok === true &&
  (estimate.params.ngl !== 'all' || (estimate.params.ncmoe !== undefined && estimate.params.ncmoe !== 0));

/** Each NVIDIA card (persistence, power limit, PCIe link, resizable BAR), then the driver and nvidia_uvm. */
const nvidiaChecks = (ctx: CheckContext, nvidia: ReadonlyArray<GpuSample>): Array<Check> => {
  const out: Array<Check> = [];
  const push = (c: Check): void => {
    out.push(c);
  };
  const { readings: r } = ctx;
  const retained = (bus: string): boolean => Arr.contains(ctx.retainedBusIds, bus);
  for (const g of nvidia) {
    const bus = g.busId;
    const on = retained(bus);
    // nvidia-smi's own index need not match ours (sorted by bus id): the UUID names the card unambiguously.
    const smiId = Str.startsWith('nvidia:')(g.key) ? Str.slice('nvidia:'.length)(g.key) : bus;
    // persistence
    {
      const id = `nvidia.persistence.${bus}`;
      const label = `Persistence ${g.name}`;
      const impact = 'slower first load and card wake-up';
      if (!on) push({ id, family: 'nvidia', label, state: 'na', detail: NA, impact });
      else if (Predicate.isNullish(g.persistence))
        push({ id, family: 'nvidia', label, state: 'unknown', detail: 'not reported by NVML', impact });
      else if (g.persistence) push({ id, family: 'nvidia', label, state: 'ok', detail: 'enabled', impact });
      else
        push({
          id,
          family: 'nvidia',
          label,
          state: 'warn',
          detail: 'disabled',
          command: `sudo nvidia-smi -i ${smiId} -pm 1`,
          persistence: 'session',
          impact,
        });
    }
    // power limit
    {
      const id = `nvidia.powerlimit.${bus}`;
      const label = `Power limit ${g.name}`;
      const impact = 'clocks capped under load';
      const { powerLimitW: limit, powerDefaultLimitW: byDefault } = g;
      if (!on) push({ id, family: 'nvidia', label, state: 'na', detail: NA, impact });
      else if (Predicate.isNullish(limit) || Predicate.isNullish(byDefault))
        push({ id, family: 'nvidia', label, state: 'unknown', detail: 'unknown limit', impact });
      else if (limit < byDefault - 1)
        push({
          id,
          family: 'nvidia',
          label,
          state: 'warn',
          detail: `${Math.round(limit)} W, default ${Math.round(byDefault)} W`,
          command: `sudo nvidia-smi -i ${smiId} -pl ${Math.round(byDefault)}`,
          persistence: 'session',
          impact,
        });
      else
        push({
          id,
          family: 'nvidia',
          label,
          state: 'ok',
          detail: `${Math.round(limit)} W (default)`,
          impact,
        });
    }
    push(pcieCheck('nvidia', g));
    // resizable BAR
    {
      const id = `nvidia.rebar.${bus}`;
      const label = `Resizable BAR ${g.name}`;
      const impact = 'host→VRAM transfers through a 256 MiB window';
      const bar = r.bar1Bytes[bus];
      if (bar === undefined || g.vramTotalBytes <= 0)
        push({ id, family: 'nvidia', label, state: 'unknown', detail: 'unknown BAR1 size', impact });
      else if (bar < g.vramTotalBytes)
        push({
          id,
          family: 'nvidia',
          label,
          state: 'warn',
          detail: `BAR1 ${fmtBytes(bar)} < VRAM ${fmtBytes(g.vramTotalBytes)}: enable Resizable BAR / Above 4G decoding in the BIOS`,
          persistence: 'permanent',
          impact,
        });
      else push({ id, family: 'nvidia', label, state: 'ok', detail: `BAR1 ${fmtBytes(bar)}`, impact });
    }
  }
  {
    const id = 'nvidia.driver';
    const label = 'NVIDIA driver';
    const impact = 'the build’s CUDA backend fails to start';
    const cuda =
      r.cudaDriver === null
        ? ''
        : `, CUDA ${Math.floor(r.cudaDriver / 1000)}.${Math.floor((r.cudaDriver % 1000) / 10)}`;
    if (r.cudaDriverError)
      push({
        id,
        family: 'nvidia',
        label,
        state: 'warn',
        detail: `too old for the build’s CUDA (driver ${r.driver ?? '?'}${cuda}): update the driver`,
        persistence: 'permanent',
        impact,
      });
    else if (r.driver === null)
      push({ id, family: 'nvidia', label, state: 'unknown', detail: 'unknown version', impact });
    else push({ id, family: 'nvidia', label, state: 'ok', detail: `driver ${r.driver}${cuda}`, impact });
  }
  {
    const id = 'nvidia.uvm';
    const label = 'Module nvidia_uvm';
    const impact = 'CUDA fails to initialize';
    if (!Arr.isReadonlyArrayNonEmpty(r.modules))
      push({ id, family: 'nvidia', label, state: 'unknown', detail: '/proc/modules unreadable', impact });
    else if (Arr.contains(r.modules, 'nvidia_uvm'))
      push({ id, family: 'nvidia', label, state: 'ok', detail: 'loaded', impact });
    else
      push({
        id,
        family: 'nvidia',
        label,
        state: 'warn',
        detail: 'missing',
        command: 'sudo modprobe nvidia_uvm',
        persistence: 'session',
        impact,
      });
  }
  return out;
};

/** Each AMD card (DPM level, PCIe link), the HIP backend, then the ROCm target of each card. */
const amdChecks = (ctx: CheckContext, amd: ReadonlyArray<GpuSample>): Array<Check> => {
  const out: Array<Check> = [];
  const push = (c: Check): void => {
    out.push(c);
  };
  const { readings: r } = ctx;
  const retained = (bus: string): boolean => Arr.contains(ctx.retainedBusIds, bus);
  const anyRetained = Arr.some(amd, (g) => retained(g.busId));
  for (const g of amd) {
    const id = `amd.dpm.${g.busId}`;
    const label = `DPM level ${g.name}`;
    const impact = 'clocks fluctuate under load';
    const dpm = r.amdDpm[g.busId];
    if (!retained(g.busId)) push({ id, family: 'amd', label, state: 'na', detail: NA, impact });
    else if (dpm === undefined)
      push({
        id,
        family: 'amd',
        label,
        state: 'unknown',
        detail: 'power_dpm_force_performance_level unreadable',
        impact,
      });
    else if (dpm.level === 'auto')
      push({
        id,
        family: 'amd',
        label,
        state: 'warn',
        detail: 'auto',
        command: `echo high | sudo tee ${dpm.path}`,
        persistence: 'session',
        impact,
      });
    else push({ id, family: 'amd', label, state: 'ok', detail: dpm.level, impact });
    push(pcieCheck('amd', g));
  }
  {
    const id = 'amd.hip';
    const label = 'Backend ROCm/HIP';
    const impact = 'the AMD card runs on Vulkan, slower';
    if (!anyRetained) push({ id, family: 'amd', label, state: 'na', detail: NA, impact });
    else if (!Arr.isReadonlyArrayNonEmpty(r.backendLibs))
      push({ id, family: 'amd', label, state: 'unknown', detail: 'build libraries not found', impact });
    else if (Arr.some(r.backendLibs, Str.startsWith('libggml-hip')))
      push({ id, family: 'amd', label, state: 'ok', detail: 'present', impact });
    else
      push({
        id,
        family: 'amd',
        label,
        state: 'warn',
        detail: 'missing: rebuild llama.cpp with -DGGML_HIP=ON, otherwise Vulkan',
        persistence: 'permanent',
        impact,
      });
  }
  for (const g of amd) {
    const id = `amd.rocm-gfx.${g.busId}`;
    const label = `ROCm target ${g.name}`;
    const impact = 'HIP cannot run on the card: llama-server fails, or falls back to Vulkan';
    const gfx = r.amdGfx[g.busId];
    if (!retained(g.busId)) push({ id, family: 'amd', label, state: 'na', detail: NA, impact });
    else if (gfx === undefined)
      push({
        id,
        family: 'amd',
        label,
        state: 'warn',
        detail: 'not seen by ROCm (no KFD node): check the amdgpu driver and the render group',
        persistence: 'permanent',
        impact,
      });
    else if (r.hipTargets === null)
      push({ id, family: 'amd', label, state: 'unknown', detail: `${gfx}: no HIP build to check`, impact });
    else if (!Arr.isReadonlyArrayNonEmpty(r.hipTargets))
      push({
        id,
        family: 'amd',
        label,
        state: 'unknown',
        detail: `${gfx}: the targets of libggml-hip.so cannot be read`,
        impact,
      });
    else if (Arr.some(r.hipTargets, (target) => target === gfx || target === genericOf(gfx)))
      push({ id, family: 'amd', label, state: 'ok', detail: `${gfx}, in the build`, impact });
    else
      push({
        id,
        family: 'amd',
        label,
        state: 'warn',
        detail: `${gfx} not in the build (${Arr.join(r.hipTargets, ', ')}): rebuild with -DAMDGPU_TARGETS=${gfx}, or set HSA_OVERRIDE_GFX_VERSION`,
        persistence: 'permanent',
        impact,
      });
  }
  return out;
};

/** CPU and memory: governor, transparent hugepages, memlock, swappiness, NUMA. */
const cpuChecks = (ctx: CheckContext, overflow: boolean): Array<Check> => {
  const out: Array<Check> = [];
  const push = (c: Check): void => {
    out.push(c);
  };
  const { readings: r, estimate } = ctx;
  {
    const id = 'cpu.governor';
    const label = 'CPU governor';
    const impact = 'slower prompt processing and CPU offload';
    const bad = Arr.head(Arr.filter(r.governors, (g) => g !== 'performance'));
    if (!Arr.isReadonlyArrayNonEmpty(r.governors))
      push({ id, family: 'cpu', label, state: 'unknown', detail: 'cpufreq unreadable', impact });
    else if (Option.isNone(bad)) push({ id, family: 'cpu', label, state: 'ok', detail: 'performance', impact });
    else
      push({
        id,
        family: 'cpu',
        label,
        state: 'warn',
        detail: bad.value,
        command: 'echo performance | sudo tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor',
        persistence: 'session',
        impact,
      });
  }
  {
    const id = 'cpu.thp';
    const label = 'Transparent hugepages';
    const impact = 'slower access to weights in RAM';
    if (r.thp === null) push({ id, family: 'cpu', label, state: 'unknown', detail: 'unreadable', impact });
    else if (r.thp === 'never')
      push({
        id,
        family: 'cpu',
        label,
        state: 'warn',
        detail: 'never; permanent: transparent_hugepage=madvise on the kernel cmdline',
        command: 'echo madvise | sudo tee /sys/kernel/mm/transparent_hugepage/enabled',
        persistence: 'session',
        impact,
      });
    else push({ id, family: 'cpu', label, state: 'ok', detail: r.thp, impact });
  }
  {
    const id = 'cpu.memlock';
    const label = 'memlock limit';
    const impact = '--load-mode mmap+mlock fails, weights can be evicted';
    const wantsMlock = estimate !== null && locksMemory(estimate.serverArgs);
    const need = ctx.model?.fileBytes ?? 0;
    if (!wantsMlock)
      push({ id, family: 'cpu', label, state: 'ok', detail: '--load-mode mmap+mlock not recommended here', impact });
    else if (r.memlockLimitBytes === null)
      push({ id, family: 'cpu', label, state: 'unknown', detail: 'unreadable', impact });
    else if (r.memlockLimitBytes < need)
      push({
        id,
        family: 'cpu',
        label,
        state: 'warn',
        detail: `${fmtBytes(r.memlockLimitBytes)} < model ${fmtBytes(need)}; permanent: /etc/security/limits.conf`,
        command: 'ulimit -l unlimited',
        persistence: 'session',
        impact,
      });
    else
      push({
        id,
        family: 'cpu',
        label,
        state: 'ok',
        detail: r.memlockLimitBytes === Number.POSITIVE_INFINITY ? 'unlimited' : fmtBytes(r.memlockLimitBytes),
        impact,
      });
  }
  {
    const id = 'cpu.swappiness';
    const label = 'vm.swappiness';
    const impact = 'weights in RAM get swapped out';
    if (r.swappiness === null) push({ id, family: 'cpu', label, state: 'unknown', detail: 'unreadable', impact });
    else if (overflow && r.swappiness > 10)
      push({
        id,
        family: 'cpu',
        label,
        state: 'warn',
        detail: `${r.swappiness} while the model spills into RAM; permanent: /etc/sysctl.d/`,
        command: 'sudo sysctl vm.swappiness=10',
        persistence: 'session',
        impact,
      });
    else push({ id, family: 'cpu', label, state: 'ok', detail: String(r.swappiness), impact });
  }
  {
    const id = 'cpu.numa';
    const label = 'NUMA nodes';
    const impact = 'remote memory accesses';
    if (ctx.cpu.numaNodes <= 1) push({ id, family: 'cpu', label, state: 'ok', detail: 'single node', impact });
    else if (estimate !== null && Arr.contains(estimate.serverArgs, '--numa'))
      push({
        id,
        family: 'cpu',
        label,
        state: 'ok',
        detail: `${ctx.cpu.numaNodes} nodes, --numa distribute recommended`,
        impact,
      });
    else
      push({
        id,
        family: 'cpu',
        label,
        state: 'warn',
        detail: `${ctx.cpu.numaNodes} nodes without --numa: add --numa distribute to the profile`,
        persistence: 'permanent',
        impact,
      });
  }
  return out;
};

/** The llama.cpp build: CUDA backend, SIMD instructions, age. */
const buildChecks = (ctx: CheckContext, nvidia: ReadonlyArray<GpuSample>): Array<Check> => {
  const out: Array<Check> = [];
  const push = (c: Check): void => {
    out.push(c);
  };
  const { readings: r } = ctx;
  {
    const id = 'build.cuda';
    const label = 'Backend CUDA';
    const impact = 'NVIDIA cards go unused';
    const cudaListed = Arr.some(ctx.devices, (d) => d.backend === 'CUDA');
    if (cudaListed) push({ id, family: 'build', label, state: 'ok', detail: 'present', impact });
    else if (!Arr.isReadonlyArrayNonEmpty(nvidia))
      push({ id, family: 'build', label, state: 'ok', detail: 'no NVIDIA card', impact });
    else if (!Arr.isReadonlyArrayNonEmpty(r.backendLibs))
      push({ id, family: 'build', label, state: 'unknown', detail: 'build libraries not found', impact });
    else if (Arr.some(r.backendLibs, Str.startsWith('libggml-cuda')))
      push({ id, family: 'build', label, state: 'ok', detail: 'present', impact });
    else
      push({
        id,
        family: 'build',
        label,
        state: 'warn',
        detail: 'missing: rebuild llama.cpp with -DGGML_CUDA=ON',
        persistence: 'permanent',
        impact,
      });
  }
  {
    const id = 'build.simd';
    const label = 'Build SIMD instructions';
    const impact = 'slower CPU compute';
    const want = Arr.filter(['AVX2', 'AVX512'], (f) => Arr.contains(ctx.cpu.flags, f === 'AVX2' ? 'avx2' : 'avx512f'));
    const info = r.systemInfo;
    if (info === null)
      push({
        id,
        family: 'build',
        label,
        state: 'unknown',
        detail: 'no system_info in the logs: start the server first',
        impact,
      });
    else {
      const missing = Arr.filter(want, (f) => !new RegExp(`\\b${f} = 1\\b`).test(info));
      if (!Arr.isArrayNonEmpty(missing))
        push({
          id,
          family: 'build',
          label,
          state: 'ok',
          detail: Arr.isArrayNonEmpty(want) ? Arr.join(want, ', ') : 'none',
          impact,
        });
      else
        push({
          id,
          family: 'build',
          label,
          state: 'warn',
          detail: `${Arr.join(missing, ', ')} available but unused: rebuild with -DGGML_NATIVE=ON`,
          persistence: 'permanent',
          impact,
        });
    }
  }
  {
    const id = 'build.age';
    const label = 'Build age';
    const impact = 'missing recent optimizations and fixes';
    if (r.buildDate === null)
      push({ id, family: 'build', label, state: 'unknown', detail: 'unknown date (no git repository)', impact });
    else {
      const age = Math.floor((ctx.now - r.buildDate) / 86400_000);
      if (ctx.now - r.buildDate > OLD_BUILD_MS)
        push({
          id,
          family: 'build',
          label,
          state: 'warn',
          detail: days(age),
          command: 'git pull && cmake --build build',
          persistence: 'permanent',
          impact,
        });
      else push({ id, family: 'build', label, state: 'ok', detail: days(age), impact });
    }
  }
  return out;
};

/** Kernel and model disk: IOMMU, disk type, disk bandwidth, swap. */
const kernelChecks = (ctx: CheckContext, overflow: boolean): Array<Check> => {
  const out: Array<Check> = [];
  const push = (c: Check): void => {
    out.push(c);
  };
  const { readings: r } = ctx;
  {
    const id = 'kernel.iommu';
    const label = 'IOMMU';
    const impact = 'slower copies between cards';
    const pt =
      /\biommu=pt\b/.test(r.cmdline) || /\bamd_iommu=off\b/.test(r.cmdline) || /\bintel_iommu=off\b/.test(r.cmdline);
    if (r.iommuActive === null)
      push({ id, family: 'kernel', label, state: 'unknown', detail: '/sys/class/iommu unreadable', impact });
    else if (!r.iommuActive || pt)
      push({ id, family: 'kernel', label, state: 'ok', detail: r.iommuActive ? 'passthrough' : 'inactive', impact });
    else if (ctx.retainedBusIds.length < 2)
      push({ id, family: 'kernel', label, state: 'ok', detail: 'active, single card', impact });
    else
      push({
        id,
        family: 'kernel',
        label,
        state: 'warn',
        detail: 'active without passthrough: add iommu=pt to the kernel cmdline (reboot)',
        persistence: 'permanent',
        impact,
      });
  }
  {
    const id = 'kernel.disk';
    const label = 'Model disk';
    const impact = 'slow loading';
    const d = r.modelDisk;
    if (d === null) push({ id, family: 'kernel', label, state: 'unknown', detail: 'unknown', impact });
    else if (d.rotational === true)
      push({
        id,
        family: 'kernel',
        label,
        state: 'warn',
        detail: 'spinning disk: move the model to a local SSD',
        persistence: 'permanent',
        impact,
      });
    else if (d.fsType !== null && NETWORK_FS.test(d.fsType))
      push({
        id,
        family: 'kernel',
        label,
        state: 'warn',
        detail: `${d.fsType}: move the model to a local SSD`,
        persistence: 'permanent',
        impact,
      });
    else
      push({
        id,
        family: 'kernel',
        label,
        state: 'ok',
        detail: `${d.fsType ?? '?'}${d.rotational === false ? ', SSD' : ''}`,
        impact,
      });
  }
  {
    const id = 'kernel.disk-speed';
    const label = 'Model disk bandwidth';
    const impact = 'a model that spills out of RAM reads the disk on every token';
    const d = ctx.diskSpeed;
    if (d === null)
      push({
        id,
        family: 'kernel',
        label,
        state: 'unknown',
        detail: 'not measured: “Measure disk” button',
        impact,
      });
    else if (d.bytesPerSec < DISK_OK_BPS)
      push({
        id,
        family: 'kernel',
        label,
        state: 'warn',
        detail: `sequential read ${fmtBytes(d.bytesPerSec)}/s${overflow ? ' while the model spills over' : ''}`,
        impact,
      });
    else
      push({
        id,
        family: 'kernel',
        label,
        state: 'ok',
        detail: `sequential read ${fmtBytes(d.bytesPerSec)}/s`,
        impact,
      });
  }
  {
    const id = 'kernel.swap';
    const label = 'Swap';
    const impact = 'stuttering generation';
    if (ctx.mem === null) push({ id, family: 'kernel', label, state: 'unknown', detail: 'unknown memory', impact });
    else if (overflow && ctx.mem.swapUsedBytes > 0)
      push({
        id,
        family: 'kernel',
        label,
        state: 'warn',
        detail: `${fmtBytes(ctx.mem.swapUsedBytes)} used while the model spills over: lower -c or raise --n-cpu-moe`,
        impact,
      });
    else
      push({
        id,
        family: 'kernel',
        label,
        state: 'ok',
        detail: ctx.mem.swapUsedBytes > 0 ? `${fmtBytes(ctx.mem.swapUsedBytes)} used` : 'unused',
        impact,
      });
  }

  return out;
};

/** The checks of the machine, in a fixed order: NVIDIA cards, AMD cards, CPU and memory, the build, kernel and disk. */
export const runChecks = (ctx: CheckContext): Array<Check> => {
  const overflow = spillsOver(ctx.estimate);
  const nvidia = Arr.filter(ctx.gpus, (g) => g.vendor === 'nvidia');
  const amd = Arr.filter(ctx.gpus, (g) => g.vendor === 'amd');
  return [
    ...(Arr.isArrayNonEmpty(nvidia) ? nvidiaChecks(ctx, nvidia) : []),
    ...(Arr.isArrayNonEmpty(amd) ? amdChecks(ctx, amd) : []),
    ...cpuChecks(ctx, overflow),
    ...buildChecks(ctx, nvidia),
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
