import { zstdDecompressSync } from 'node:zlib';
import { MiB } from '@llama-webui/shared';
import {
  Array as Arr,
  Effect,
  FileSystem,
  Number as Num,
  Option,
  Order,
  Path,
  Record as Rec,
  Stream,
  String as Str,
} from 'effect';
import { pipe } from 'effect/Function';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { which } from '../bench/which.ts';
import { resolveModelDisk } from '../collectors/disk.ts';
import { readTrimmed } from '../collectors/read.ts';
import type { SysReadings } from './checks.ts';
import type { Memo } from './TuningMemo.ts';

/** How long `git log` may take to give the build date. */
const GIT_TIMEOUT = '5 seconds';

/** How many levels above the binary's folder a git checkout is looked for (`build/bin/llama-server`). */
const GIT_DEPTH = 4;

/** The entries of a folder, None when it cannot be read. */
const listDir = (dir: string) => Effect.flatMap(FileSystem.FileSystem, (fs) => Effect.option(fs.readDirectory(dir)));

/** The entries of a folder, none when it cannot be read. */
const namesIn = (dir: string) => Effect.map(listDir(dir), Option.getOrElse(Arr.empty<string>));

/**
 * The absolute, symlink-free path of a binary: a bare name is looked up in the `PATH`, a relative path is taken from
 * the working folder. None when it cannot be found.
 */
export const resolveBinary = Effect.fn('tuning.resolveBinary')(function* (binary: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found = Str.includes('/')(binary) ? Option.some(binary) : yield* which(binary);
  if (Option.isNone(found)) return Option.none<string>();
  return yield* Effect.option(fs.realPath(path.resolve(found.value)));
});

/** The git checkout holding `dir` (the folder itself or one of its parents, up to `GIT_DEPTH` levels). */
const gitRoot = Effect.fn('tuning.gitRoot')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = dir;
  for (let i = 0; i < GIT_DEPTH; i++) {
    const exists = yield* fs.exists(path.join(current, '.git')).pipe(Effect.orElseSucceed(() => false));
    if (exists) return Option.some(current);
    const up = path.dirname(current);
    if (up === current) break;
    current = up;
  }
  return Option.none<string>();
});

/** The date of the last commit of `repo`, in ms; None when git fails, says nothing, or takes over `GIT_TIMEOUT`. */
const lastCommitMs = Effect.fn('tuning.lastCommitMs')(function* (repo: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const out = yield* spawner
    .string(
      ChildProcess.make('git', ['-C', repo, 'log', '-1', '--format=%ct'], {
        stdin: 'ignore',
        stderr: 'ignore',
        forceKillAfter: '1 second',
      }),
    )
    .pipe(Effect.timeoutOption(GIT_TIMEOUT), Effect.orElseSucceed(Option.none<string>));
  return Option.flatMap(out, (text) => {
    const seconds = Number(Str.trim(text));
    return Number.isFinite(seconds) && seconds > 0 ? Option.some(seconds * 1000) : Option.none<number>();
  });
});

/** The largest of the first six BARs of a PCI `resource` file (the VRAM aperture); 0 when there is none. */
export const largestBar = (resource: string | null): number => {
  if (resource === null) return 0;
  const sizes = Arr.getSomes(
    Arr.map(Arr.take(Str.split(resource, '\n'), 6), (line) => {
      const [start, end] = Str.split(Str.trim(line), /\s+/);
      if (end === undefined || start === '' || end === '') return Option.none<number>();
      return Option.liftThrowable(() => Number(BigInt(end) - BigInt(start) + 1n))();
    }),
  );
  return Arr.reduce(sizes, 0, (max, size) => Math.max(max, size));
};

/** A field of `/proc/mounts` as it was before the kernel escaped it (space, tab, newline, `#`, then `\\` itself, last). */
const unescapeMount = (field: string): string =>
  pipe(
    field,
    Str.replaceAll('\\040', ' '),
    Str.replaceAll('\\011', '\t'),
    Str.replaceAll('\\012', '\n'),
    Str.replaceAll('\\043', '#'),
    Str.replaceAll('\\134', '\\'),
  );

/**
 * The type of the filesystem mounted at the longest mount point of `/proc/mounts` that covers `path` (without
 * symlinks). Of two mounts at one point the last one is seen: it hides the other (the share mounted over its `autofs`).
 */
export const fsTypeOf = (options: { readonly mounts: string | null; readonly path: string }): string | null => {
  const { mounts, path } = options;
  if (mounts === null) return null;
  const covering = Arr.getSomes(
    Arr.map(Str.split(mounts, '\n'), (line) => {
      const [, escaped, type] = Str.split(line, /\s+/);
      if (escaped === undefined || type === undefined || escaped === '' || type === '') return Option.none();
      const point = unescapeMount(escaped);
      const covers = point === '/' || path === point || Str.startsWith(`${point}/`)(path);
      return covers ? Option.some({ point, type }) : Option.none();
    }),
  );
  const best = Arr.reduce(covering, Option.none<{ readonly point: string; readonly type: string }>(), (acc, m) =>
    Option.isNone(acc) || m.point.length >= acc.value.point.length ? Option.some(m) : acc,
  );
  return Option.match(best, { onNone: () => null, onSome: (m) => m.type });
};

/**
 * The gfx target of a KFD `gfx_target_version` (MMmmss, the minor and the stepping written in hex): 120001 → gfx1201,
 * 100306 → gfx1036, 90010 → gfx90a. None for 0 (a CPU node) or a value that is not one.
 */
export const gfxName = (version: number): Option.Option<string> => {
  if (!Number.isSafeInteger(version) || version <= 0) return Option.none();
  const major = Math.floor(version / 10000);
  const minor = Math.floor(version / 100) % 100;
  const step = version % 100;
  return Option.some(`gfx${major}${minor.toString(16)}${step.toString(16)}`);
};

/** The PCI bus id of a KFD node: its `domain` and `location_id` (bus << 8 | device << 3 | function). */
export const kfdBusId = ({ domain, location }: { readonly domain: number; readonly location: number }): string => {
  const hex = (n: number, width: number) => Str.padStart(width, '0')(n.toString(16));
  return `${hex(domain, 4)}:${hex((location >> 8) & 0xff, 2)}:${hex((location >> 3) & 0x1f, 2)}.${location & 7}`;
};

/** The numbers of a KFD `properties` file (`name value` lines). */
const kfdProperties = (text: string): Readonly<Record<string, number>> =>
  Rec.fromEntries(
    Arr.getSomes(
      Arr.map(Str.split(text, '\n'), (line) => {
        const [key, value] = Str.split(Str.trim(line), /\s+/);
        if (value === undefined || key === '' || value === '') return Option.none();
        const n = Number(value);
        return Number.isFinite(n) ? Option.some([key, n] as const) : Option.none();
      }),
    ),
  );

/** The gfx target of each GPU the ROCm kernel driver (KFD) exposes, by PCI bus id; empty without KFD. */
const readKfd = Effect.fn('tuning.readKfd')(function* (sys: string) {
  const path = yield* Path.Path;
  const nodes = path.join(sys, 'class/kfd/kfd/topology/nodes');
  const names = yield* namesIn(nodes);
  const read = yield* Effect.forEach(names, (node) =>
    Effect.map(readTrimmed(path.join(nodes, node, 'properties')), (text) => {
      if (text === null) return Option.none();
      const props = kfdProperties(text);
      return Option.map(
        gfxName(props.gfx_target_version ?? 0),
        (gfx) => [kfdBusId({ domain: props.domain ?? 0, location: props.location_id ?? 0 }), gfx] as const,
      );
    }),
  );
  return Rec.fromEntries(Arr.getSomes(read));
});

/** A code object's target in an offload bundle: `amdgcn-amd-amdhsa--gfx1201`, `…--gfx11-generic`, `…--gfx90a:xnack-`. */
const HIP_TARGET = /amdgcn-amd-amdhsa--(gfx[0-9a-f]+(?:-[0-9]+)*(?:-generic)?)/g;

/** How much of a chunk's end is kept for the next one: a target cut in two by the chunks is still found. */
const TARGET_OVERLAP = 64;

/**
 * Magic of a compressed offload bundle (`clang-offload-bundler --compress`, the default of llama.cpp's HIP build
 * since #35094): the targets are then in no readable form in the file.
 */
const COMPRESSED_BUNDLE = /CCOB/g;
/** The method of a compressed bundle LLVM built with zstd writes; zlib (0) is not read. */
const ZSTD = 1;
/** The longest header: magic, version and method (u16), then v2 `total u32, raw u32, hash u64`, v3 both sizes u64. */
const BUNDLE_HEADER_MAX = 32;
/** The compressed bundle of one source file is under 1 MiB, its code under 10 MiB: more is the magic by chance. */
const BUNDLE_MAX = 256 * MiB;
/** A bundle starts with the table of its code objects, each with its target: the code after it is not read. */
const BUNDLE_TABLE = 64 * 1024;

/** The header's size and the bundle's whole size, from its first bytes; none when they are not a bundle this reads. */
const compressedBundle = (bytes: Uint8Array): Option.Option<{ readonly header: number; readonly total: number }> => {
  if (bytes.length < BUNDLE_HEADER_MAX) return Option.none();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(6, true) !== ZSTD) return Option.none();
  const version = view.getUint16(4, true);
  const sized =
    version === 2
      ? Option.some({ header: 24, total: view.getUint32(8, true) })
      : version === 3
        ? Option.some({ header: 32, total: Number(view.getBigUint64(8, true)) })
        : Option.none();
  return Option.filter(sized, (b) => b.total > b.header && b.total <= BUNDLE_MAX);
};

/** The bytes a zstd frame holds; none when `compressed` is not one, or holds more than a bundle does. */
const unzstd = Option.liftThrowable((compressed: Uint8Array) =>
  zstdDecompressSync(compressed, { maxOutputLength: BUNDLE_MAX }),
);

/** The targets of the compressed bundle at `offset` and where it ends; none when it is not one, or is cut short. */
const readCompressedBundle = Effect.fn('tuning.readCompressedBundle')(function* (
  file: FileSystem.File,
  offset: number,
) {
  const header = yield* file.readAlloc(BUNDLE_HEADER_MAX, { position: BigInt(offset) });
  const bundle = Option.flatMap(header, compressedBundle);
  if (Option.isNone(bundle)) return Option.none();
  const size = bundle.value.total - bundle.value.header;
  const data = yield* file.readAlloc(size, { position: BigInt(offset + bundle.value.header) });
  if (Option.isNone(data) || data.value.length < size) return Option.none();
  const raw = unzstd(data.value);
  if (Option.isNone(raw)) return Option.none();
  const table = new TextDecoder('latin1').decode(raw.value.subarray(0, BUNDLE_TABLE));
  const targets = Arr.flatMap(Arr.fromIterable(Str.matchAll(HIP_TARGET)(table)), (match) =>
    match[1] === undefined ? [] : [match[1]],
  );
  return Option.some({ targets, end: offset + bundle.value.total });
});

/** The targets of the compressed bundles that start at `offsets`, in the order of the file. */
const readCompressedTargets = Effect.fn('tuning.readCompressedTargets')(
  function* (path: string, offsets: ReadonlyArray<number>) {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.open(path);
    const targets: Array<string> = [];
    let end = 0;
    for (const offset of offsets) {
      // Inside the bundle just read: the magic by chance in its compressed bytes.
      if (offset < end) continue;
      const read = yield* Effect.orElseSucceed(readCompressedBundle(file, offset), () => Option.none());
      if (Option.isNone(read)) continue;
      targets.push(...read.value.targets);
      end = read.value.end;
    }
    return targets;
  },
  Effect.scoped,
  Effect.orElseSucceed((): Array<string> => []),
);

/**
 * The gfx targets a HIP library was built for, sorted: the names of its offload bundles, read in one pass over the
 * file (a build for several cards is hundreds of MB), then from each compressed bundle that pass found. Empty when
 * none is readable.
 */
export const readHipTargets = Effect.fn('tuning.readHipTargets')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const decoder = new TextDecoder('latin1');
  const found = yield* fs.stream(file).pipe(
    Stream.runFold(
      () => ({ tail: '', read: 0, targets: new Set<string>(), bundles: new Set<number>() }),
      (acc, chunk) => {
        // One character per byte: an index in the text is an offset in the file.
        const text = acc.tail + decoder.decode(chunk);
        const start = acc.read - acc.tail.length;
        for (const match of Str.matchAll(HIP_TARGET)(text)) if (match[1] !== undefined) acc.targets.add(match[1]);
        for (const match of Str.matchAll(COMPRESSED_BUNDLE)(text)) {
          if (match.index !== undefined) acc.bundles.add(start + match.index);
        }
        return { ...acc, tail: Str.slice(-TARGET_OVERLAP)(text), read: acc.read + chunk.length };
      },
    ),
    Effect.orElseSucceed(() => ({ targets: new Set<string>(), bundles: new Set<number>() })),
  );
  const offsets = Arr.sort(Arr.fromIterable(found.bundles), Order.Number);
  const compressed = Arr.isReadonlyArrayNonEmpty(offsets) ? yield* readCompressedTargets(file, offsets) : [];
  return Arr.sort(Arr.dedupe([...found.targets, ...compressed]), Order.String);
});

/** The number of a `cpuN` folder name. */
const cpuIndex = (name: string): number => Number(Str.slice(3)(name));

const byCpuIndex = Order.mapInput(Num.Order, cpuIndex);

/** `readHipTargets` of `file`, kept in `memo` under its path, mtime and size: a rebuild reads it again. */
const hipTargetsOf = Effect.fn('tuning.hipTargetsOf')(function* (file: string, memo?: Memo<ReadonlyArray<string>>) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* Effect.option(fs.stat(file));
  if (Option.isNone(info)) return [];
  const mtime = info.value.mtime.pipe(
    Option.map((d) => d.getTime()),
    Option.getOrElse(() => 0),
  );
  const key = `${file}\0${mtime}\0${info.value.size}`;
  if (memo === undefined) return yield* readHipTargets(file);
  const kept = yield* memo.get(key);
  if (Option.isSome(kept)) return kept.value;
  const targets = yield* readHipTargets(file);
  yield* memo.set(key, targets);
  return targets;
});

export interface SysOptions {
  readonly procRoot?: string;
  readonly sysRoot?: string;
  /** The `binary` setting, `~` already expanded. */
  readonly binary: string;
  readonly modelPath: string | null;
  readonly logLines: ReadonlyArray<{ readonly text: string }>;
  /** The driver's versions NVML gives; null (or missing) with nvidia-smi. */
  readonly nvml?: { readonly driver: string | null; readonly cudaDriver: number | null } | null;
  /** PCI bus ids of the GPUs to look at (BAR1, DPM); every AMD card when missing. */
  readonly busIds?: ReadonlyArray<string>;
  /** The HIP targets of a library, kept by its path, mtime and size (`TuningMemo`); read each time when missing. */
  readonly hipTargets?: Memo<ReadonlyArray<string>>;
}

/** Every reading the system checks need; each one tolerant (null or empty when unreadable), never a failure. */
export const readSys = Effect.fn('tuning.readSys')(function* (options: SysOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const proc = options.procRoot ?? '/proc';
  const sys = options.sysRoot ?? '/sys';
  const text = (file: string) => readTrimmed(file);
  const textOr = (file: string, fallback: string) => Effect.map(text(file), (t) => t ?? fallback);

  const cpuDir = path.join(sys, 'devices/system/cpu');
  const cpuNames = yield* namesIn(cpuDir);
  const cpus = Arr.sort(
    Arr.filter(cpuNames, (n) => /^cpu\d+$/.test(n)),
    byCpuIndex,
  );
  const governorReads = yield* Effect.forEach(cpus, (c) =>
    Effect.map(text(path.join(cpuDir, c, 'cpufreq/scaling_governor')), Option.fromNullishOr),
  );
  const governors = Arr.getSomes(governorReads);

  const thpRaw = yield* text(path.join(sys, 'kernel/mm/transparent_hugepage/enabled'));
  const thp = thpRaw === null || thpRaw === '' ? null : (/\[(\w+)\]/.exec(thpRaw)?.[1] ?? thpRaw);
  const limits = yield* text(path.join(proc, 'self/limits'));
  const memlockRaw = limits === null || limits === '' ? undefined : /^Max locked memory\s+(\S+)/m.exec(limits)?.[1];
  const memlockLimitBytes =
    memlockRaw === undefined ? null : memlockRaw === 'unlimited' ? Number.POSITIVE_INFINITY : Number(memlockRaw);
  const swapRaw = yield* text(path.join(proc, 'sys/vm/swappiness'));
  const swappiness = swapRaw === null ? null : Option.getOrNull(Num.parse(swapRaw));
  const cmdline = yield* textOr(path.join(proc, 'cmdline'), '');
  const iommuEntries = yield* listDir(path.join(sys, 'class/iommu'));
  const iommuActive = Option.match(iommuEntries, { onNone: () => null, onSome: Arr.isReadonlyArrayNonEmpty });
  const iommuReads = yield* Effect.forEach(options.busIds ?? [], (bus) =>
    Effect.map(text(path.join(sys, 'bus/pci/devices', bus, 'iommu_group/type')), (type) => [bus, type] as const),
  );
  const iommuTypes = Rec.fromEntries(
    Arr.getSomes(
      Arr.map(iommuReads, ([bus, type]) =>
        type === null || type === '' ? Option.none() : Option.some([bus, type] as const),
      ),
    ),
  );
  const moduleList = yield* textOr(path.join(proc, 'modules'), '');
  const modules = Arr.filter(
    Arr.map(Str.split(moduleList, '\n'), (l) => Str.split(l, /\s+/)[0]),
    Str.isNonEmpty,
  );

  const binary = yield* resolveBinary(options.binary);
  const binaryDir = Option.map(binary, (b) => path.dirname(b));
  const besideBinary = Option.isNone(binaryDir) ? [] : yield* namesIn(binaryDir.value);
  const backendLibs = Arr.sort(
    Arr.filter(besideBinary, (n) => /^libggml-.*\.so/.test(n)),
    Order.String,
  );
  const hipLib = Option.flatMap(binaryDir, (dir) =>
    Option.map(Arr.findFirst(backendLibs, Str.startsWith('libggml-hip.so')), (n) => path.join(dir, n)),
  );
  const hipTargets = Option.isNone(hipLib) ? null : yield* hipTargetsOf(hipLib.value, options.hipTargets);
  const amdGfx = yield* readKfd(sys);
  const repo = Option.isNone(binaryDir) ? Option.none<string>() : yield* gitRoot(binaryDir.value);
  const commitMs = Option.isNone(repo) ? Option.none<number>() : yield* lastCommitMs(repo.value);
  const buildDate = Option.getOrNull(commitMs);

  const moduleVersion = yield* text(path.join(sys, 'module/nvidia/version'));
  const driver = options.nvml?.driver ?? moduleVersion;
  const cudaDriver = options.nvml?.cudaDriver ?? null;

  const busIds = options.busIds ?? [];
  const bars = yield* Effect.forEach(busIds, (bus) =>
    Effect.map(text(path.join(sys, 'bus/pci/devices', bus, 'resource')), (r) => [bus, largestBar(r)] as const),
  );
  const bar1Bytes = Rec.fromEntries(Arr.filter(bars, ([, size]) => size > 0));

  const drm = path.join(sys, 'class/drm');
  const drmNames = yield* namesIn(drm);
  const cards = Arr.filter(drmNames, (n) => /^card\d+$/.test(n));
  const dpm = yield* Effect.forEach(cards, (card) =>
    Effect.gen(function* () {
      const real = yield* Effect.option(fs.realPath(path.join(drm, card, 'device')));
      if (Option.isNone(real)) return Option.none();
      const bus = path.basename(real.value);
      if (options.busIds !== undefined && !Arr.contains(busIds, bus)) return Option.none();
      const file = path.join(drm, card, 'device/power_dpm_force_performance_level');
      const level = yield* text(file);
      return level === null ? Option.none() : Option.some([bus, { level, path: file }] as const);
    }),
  );
  const amdDpm = Rec.fromEntries(Arr.getSomes(dpm));

  const systemInfo = Arr.findLast(options.logLines, (l) => Str.includes('system_info:')(l.text)).pipe(
    Option.map((l) => l.text),
    Option.getOrNull,
  );
  const cudaDriverError = Arr.some(options.logLines, (l) => /driver version is insufficient/i.test(l.text));

  let modelDisk: SysReadings['modelDisk'] = null;
  if (options.modelPath !== null && options.modelPath !== '') {
    const disk = yield* resolveModelDisk(options.modelPath, { sysRoot: sys });
    const rot = Option.isNone(disk) ? null : yield* text(path.join(sys, 'block', disk.value, 'queue/rotational'));
    const mounts = yield* text(path.join(proc, 'mounts'));
    const real = yield* fs.realPath(options.modelPath).pipe(Effect.orElseSucceed(() => options.modelPath ?? ''));
    modelDisk = {
      rotational: rot === null ? null : rot === '1',
      fsType: fsTypeOf({ mounts, path: real }),
    };
  }

  const readings: SysReadings = {
    governors,
    thp,
    memlockLimitBytes,
    swappiness,
    cmdline,
    iommuActive,
    iommuTypes,
    modules,
    backendLibs,
    driver,
    cudaDriver,
    bar1Bytes,
    amdDpm,
    amdGfx,
    hipTargets,
    buildDate,
    systemInfo,
    cudaDriverError,
    modelDisk,
  };
  return readings;
});
