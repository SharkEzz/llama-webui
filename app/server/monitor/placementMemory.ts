import {
  MiB,
  type ModelMemory,
  type ModelMemoryDevice,
  type ModelPlacement,
  type P2pStatus,
  type PlacementBuffer,
  type TopologyNode,
} from '@llama-webui/shared';
import { Array as Arr, Effect, FileSystem, Option, Path, String as Str } from 'effect';
import { readTrimmed } from '../collectors/read.ts';
import { finite } from './finite.ts';
import type { ParsedLoad } from './placementLog.ts';

/** Minimal PCI GPU identity read from sysfs for matching single-GPU SSE device names without logs. */
export interface SysfsGpu {
  readonly busId: string;
  readonly vendor: TopologyNode['vendor'];
}

const VENDORS: Readonly<Record<string, TopologyNode['vendor']>> = {
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
};

/**
 * Reads GPU PCI busIds and vendors from sysfs (`/sys/bus/pci/devices`), without waking suspended cards. Returns empty
 * when sysfs is unavailable.
 */
export const readSysfsGpus = (
  sysfsRoot = '/sys/bus/pci/devices',
): Effect.Effect<ReadonlyArray<SysfsGpu>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectory(sysfsRoot).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const out: Array<SysfsGpu> = [];
    for (const busId of entries) {
      const dir = path.join(sysfsRoot, busId);
      const cls = yield* readTrimmed(path.join(dir, 'class'));
      if (cls === null || !Str.startsWith('0x03')(Str.toLowerCase(cls))) continue;
      const rawVendor = yield* readTrimmed(path.join(dir, 'vendor'));
      const vendor = rawVendor === null ? 'other' : (VENDORS[Str.toLowerCase(rawVendor)] ?? 'other');
      out.push({ busId: Str.toLowerCase(busId), vendor });
    }
    return out;
  });

/** What a recognized local PCI backend's first device can match in sysfs. */
const firstLocalDevice = (name: string): TopologyNode['vendor'] | 'any' | null => {
  if (/^CUDA0$/i.test(name)) return 'nvidia';
  if (/^(?:ROCm|HIP)0$/i.test(name)) return 'amd';
  if (/^SYCL0$/i.test(name)) return 'intel';
  if (/^Vulkan0$/i.test(name)) return 'any';
  return null;
};

/**
 * Resolves a PCI busId for a GPU entry from `/models/sse`:
 * 1. Exact match from `busIds` (parsed from llama-server's own `using device` / NCCL logs when available).
 * 2. Unambiguous single-GPU match from `gpus` for a known local PCI backend's first device.
 * Otherwise `null` (never guesses across multiple GPUs).
 */
const resolveBusId = (
  device: ModelMemoryDevice,
  busIds: ReadonlyMap<string, string>,
  gpus: ReadonlyArray<SysfsGpu>,
): string | null => {
  if (device.kind === 'host') return null;
  const fromLogs = busIds.get(device.name);
  if (fromLogs !== undefined) return fromLogs;
  const vendor = firstLocalDevice(device.name);
  if (vendor === null) return null;
  const candidates = vendor === 'any' ? gpus : Arr.filter(gpus, (g) => g.vendor === vendor);
  return candidates.length === 1 ? (candidates[0]?.busId ?? null) : null;
};

/**
 * Builds a `ModelPlacement` from llama-server's `/models/sse` `data.memory` report (fallback when startup buffer logs
 * are missing, e.g. external server or `-lv < 4`). Returns `null` when no device holds any bytes.
 */
export const placementFromMemory = (options: {
  readonly memory: ModelMemory;
  readonly busIds?: ReadonlyMap<string, string>;
  readonly gpus?: ReadonlyArray<SysfsGpu>;
  readonly launchSeq?: number;
  readonly layers?: ModelPlacement['layers'];
  readonly p2p?: P2pStatus;
}): ModelPlacement | null => {
  const busIds = options.busIds ?? new Map<string, string>();
  const gpus = options.gpus ?? [];
  const buffers: Array<PlacementBuffer> = [];
  for (const d of options.memory.devices) {
    const modelBytes = Math.max(0, finite(d.model));
    const kvBytes = Math.max(0, finite(d.context));
    const computeBytes = Math.max(0, finite(d.compute));
    if (modelBytes + kvBytes + computeBytes <= 0) continue;
    buffers.push({
      device: d.name,
      busId: resolveBusId(d, busIds, gpus),
      modelBytes,
      kvBytes,
      computeBytes,
    });
  }
  if (buffers.length === 0) return null;
  return {
    launchSeq: options.launchSeq ?? 0,
    layers: options.layers ?? null,
    buffers,
    ...(options.p2p === undefined ? {} : { p2p: options.p2p }),
    source: 'sse',
  };
};

/** The sizes of the logs are rounded to 0.01 MiB, one line at a time: under this, both sources say the same. */
const ROUNDING = MiB;

/**
 * `logged`, or what llama-server reports when it is larger: a buffer whose line the logs did not give. `beside` is the
 * part of `logged` the report leaves out: compared without it, and kept on top of the report.
 */
const atLeast = (logged: number, reported: number, beside = 0): number =>
  finite(reported) > logged - beside + ROUNDING ? reported + beside : logged;

/**
 * The placement read from the logs, completed by the report of `/models/sse`, which sums every buffer of the main
 * context. The logs stay the base: they tell the caches, the draft model and an MTP context (`beside`) apart, which the
 * report leaves out or merges. A device spread from `Meta()` is an estimate the report has no line for: it is left as it is.
 */
export const completedBy = ({
  placement,
  beside,
  memory,
}: {
  readonly placement: ModelPlacement;
  readonly beside?: ParsedLoad['beside'];
  readonly memory: ModelMemory;
}): ModelPlacement => ({
  ...placement,
  buffers: Arr.map(placement.buffers, (b) =>
    Arr.findFirst(memory.devices, (d) => d.kind === 'device' && d.name === b.device).pipe(
      Option.filter(() => b.estimated !== true),
      Option.match({
        onNone: () => b,
        onSome: (d): PlacementBuffer => ({
          ...b,
          modelBytes: atLeast(b.modelBytes, d.model),
          kvBytes: atLeast(b.kvBytes, d.context - (b.moeCacheBytes ?? 0), beside?.get(b.device)?.kvBytes),
          computeBytes: atLeast(b.computeBytes, d.compute, beside?.get(b.device)?.computeBytes),
        }),
      }),
    ),
  ),
});
