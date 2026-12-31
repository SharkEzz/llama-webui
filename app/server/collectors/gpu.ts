import { type GpuReading, type GpuSample, MiB } from '@llama-webui/shared';
import { Array as Arr, type Effect, Option, Order, String as Str } from 'effect';
import { dual, pipe } from 'effect/Function';

/**
 * What the GPU readers must read: everything is measured, except hidden cards (the `hiddenGpus` setting), which are
 * only identified.
 */
export interface GpuNeeds {
  /** Hidden cards (PCI bus ids): not read. */
  readonly skipGpus: ReadonlyArray<string>;
}

/** Polling cadence and card filter shared by GPU readers and the NVML worker. */
export interface GpuPollConfig {
  readonly intervalMs: number;
  readonly needs: GpuNeeds;
}

export const MEASURE_ALL: GpuNeeds = { skipGpus: [] };

export const gpuNeeds = (hiddenGpus: ReadonlyArray<string>): GpuNeeds => ({
  skipGpus: hiddenGpus,
});

/** A card not to read: only identified. */
export const gpuSkipped: {
  (busId: string): (needs: GpuNeeds) => boolean;
  (needs: GpuNeeds, busId: string): boolean;
} = dual(2, (needs: GpuNeeds, busId: string): boolean => needs.skipGpus.includes(busId));

/** A card listed without its readings: asleep (`suspended`), or shown nowhere (`hidden`). */
type Identity = Pick<GpuReading, 'key' | 'vendor' | 'name' | 'busId'>;

export const identityReading: {
  (why: 'suspended' | 'hidden'): (g: Identity) => GpuReading;
  (g: Identity, why: 'suspended' | 'hidden'): GpuReading;
} = dual(2, (g: Identity, why: 'suspended' | 'hidden'): GpuReading => ({
  key: g.key,
  vendor: g.vendor,
  name: g.name,
  busId: g.busId,
  utilPct: null,
  vramUsedBytes: 0,
  vramTotalBytes: 0,
  tempC: null,
  powerW: null,
  ...(why === 'suspended' ? { suspended: true } : { hidden: true }),
}));

/** A PCI bus id in the form of sysfs: `00000000:01:00.0` and `0000:0D:00.0` give `0000:01:00.0`, `0000:0d:00.0`. */
export const normalizeBusId = (id: string): string => {
  const s = Str.toLowerCase(Str.trim(id));
  const m = /^([0-9a-f]+):([0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])$/.exec(s);
  return m === null ? s : `${pipe(m[1] ?? '', Str.slice(-4), Str.padStart(4, '0'))}:${m[2] ?? ''}`;
};

/** A card that holds less of llama-server's VRAM than this is not one of its cards. */
export const USED_GPU_THRESHOLD_BYTES = 64 * MiB;

/** The cards llama-server uses, by bus id. */
export const selectUsedGpus = (gpus: ReadonlyArray<GpuSample>): ReadonlyArray<GpuSample> =>
  pipe(
    gpus,
    Arr.filter((g) => g.procVramBytes > USED_GPU_THRESHOLD_BYTES),
    Arr.sortWith((g: GpuSample) => g.busId, Order.String),
  );

/** A process on a card (`key`), as an NVIDIA reader reports it: its VRAM there, null when the driver cannot tell. */
export interface CardProcess {
  readonly pid: number;
  readonly key: string;
  readonly usedBytes: number | null;
}

/** The VRAM of a process on a card. */
export interface ProcVram {
  readonly bytes: number;
  /** The driver cannot tell the process's own: `bytes` is all the VRAM in use on the card. */
  readonly upperBound: boolean;
}

/**
 * The VRAM `pid` holds on each card of `readings`. A process whose VRAM the driver cannot report (NVML's
 * `NVML_VALUE_NOT_AVAILABLE`, nvidia-smi's `[N/A]`) counts the card's VRAM in use (`upperBound`), so the card still
 * shows as used by it.
 */
export const procVramOf: {
  (pid: number): (readings: CardReadings) => ReadonlyMap<string, ProcVram>;
  (readings: CardReadings, pid: number): ReadonlyMap<string, ProcVram>;
} = dual(2, (readings: CardReadings, pid: number): ReadonlyMap<string, ProcVram> => {
  const vram = new Map<string, ProcVram>();
  const bytesOn = (key: string) => vram.get(key)?.bytes ?? 0;
  const unknown = new Set<string>();
  for (const p of readings.procs) {
    if (p.pid !== pid) continue;
    if (p.usedBytes === null) unknown.add(p.key);
    else vram.set(p.key, { bytes: bytesOn(p.key) + p.usedBytes, upperBound: false });
  }
  for (const key of unknown) {
    const card = Arr.findFirst(readings.gpus, (g) => g.key === key);
    vram.set(key, { bytes: Option.isSome(card) ? card.value.vramUsedBytes : bytesOn(key), upperBound: true });
  }
  return vram;
});

/** The cards and the processes on them, as one reading of an NVIDIA reader. */
export interface CardReadings {
  readonly gpus: ReadonlyArray<GpuReading>;
  readonly procs: ReadonlyArray<CardProcess>;
}

/** What every NVIDIA reader (NVML, `nvidia-smi`) gives the collector. */
export interface NvidiaReader {
  readonly gpus: Effect.Effect<ReadonlyArray<GpuReading>>;
  readonly procVram: (pid: number) => Effect.Effect<ReadonlyMap<string, ProcVram>>;
  /**
   * When the reading of what `gpus` and `procVram` give began, at the latest (ms), the older of the two: a reading that
   * began before the end of a load may miss buffers, whenever it comes. 0 before the first one. A reading
   * kept because the next one failed or is late keeps its time.
   */
  readonly readAt: Effect.Effect<number>;
  readonly refreshApps: Effect.Effect<void>;
  readonly configure: (o: GpuPollConfig) => Effect.Effect<void>;
}
