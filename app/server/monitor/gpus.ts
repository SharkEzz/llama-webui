import type { GpuReading, GpuSample } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Order } from 'effect';
import type { AmdCard } from '../collectors/amdgpu.ts';
import { hiddenAmdReading, suspendedAmdReading } from '../collectors/amdgpu.ts';
import type { Collectors } from '../collectors/Collectors.ts';
import { gpuNeeds, gpuSkipped, identityReading, type ProcVram } from '../collectors/gpu.ts';

const byBusId = Order.mapInput(Order.String, (g: GpuSample) => g.busId);

/**
 * Every card, sorted by bus id, with llama-server's VRAM on it when `pid` is one. A hidden card (`hiddenGpus`) is listed
 * by its identity only, whatever its reader gave; a sleeping AMD card is not read (a read would wake it up). The DRM
 * nodes of either are skipped when `/proc/<pid>/fdinfo` is read, which is not read at all when no AMD card is (none, all
 * hidden or asleep). A card whose read dies is left out.
 */
export const collectGpus = Effect.fn('Monitor.collectGpus')(function* (options: {
  readonly collectors: Collectors['Service'];
  readonly pid: number | null;
  readonly hiddenGpus: ReadonlyArray<string>;
}) {
  const { nvidia, amd } = options.collectors;
  const { pid } = options;
  const needs = gpuNeeds(options.hiddenGpus);
  const skipNodes = new Set<string>();
  const skip = (card: AmdCard, reading: GpuReading) => {
    for (const node of card.nodes ?? []) skipNodes.add(node);
    return reading;
  };
  const readAmd = (card: AmdCard) =>
    gpuSkipped(needs, card.pdev)
      ? Effect.succeed([skip(card, hiddenAmdReading(card))])
      : amd.suspended(card).pipe(
          Effect.flatMap((asleep) => (asleep ? Effect.succeed(skip(card, suspendedAmdReading(card))) : amd.read(card))),
          Effect.map(Arr.of),
          Effect.catchDefect(() => Effect.succeed(Arr.empty<GpuReading>())),
        );
  const [amdReadings, nvidiaReadings, nvidiaProc] = yield* Effect.all(
    [
      Effect.forEach(amd.cards, readAmd, { concurrency: 'unbounded' }).pipe(Effect.map(Arr.flatten)),
      nvidia.gpus,
      pid === null ? Effect.succeed(new Map<string, ProcVram>()) : nvidia.procVram(pid),
    ],
    { concurrency: 'unbounded' },
  );
  // After the AMD reads: they named the nodes to skip. Without an AMD card read, no VRAM of the process is shown on one.
  const amdRead = Arr.some(amdReadings, (g) => g.hidden !== true && g.suspended !== true);
  const amdProc =
    pid === null || !amdRead ? Option.some(new Map<string, number>()) : yield* amd.procVram(pid, skipNodes);
  const sample =
    (procOn: (card: GpuReading) => ProcVram | undefined) =>
    (g: GpuReading): GpuSample => {
      if (gpuSkipped(needs, g.busId)) return { ...identityReading(g, 'hidden'), procVramBytes: 0 };
      if (g.suspended === true || g.hidden === true) return { ...g, procVramBytes: 0 };
      const proc = procOn(g);
      return {
        ...g,
        procVramBytes: proc?.bytes ?? 0,
        ...(proc?.upperBound === true ? { procVramUpperBound: true } : {}),
      };
    };
  const onNvidia = (g: GpuReading) => nvidiaProc.get(g.key);
  // amdgpu counts the process's own VRAM. For a process of another user it is unknown: all the VRAM in use bounds it.
  const onAmd = (g: GpuReading): ProcVram =>
    Option.match(amdProc, {
      onNone: () => ({ bytes: g.vramUsedBytes, upperBound: true }),
      onSome: (perCard) => ({ bytes: perCard.get(g.key) ?? 0, upperBound: false }),
    });
  return Arr.sort([...Arr.map(nvidiaReadings, sample(onNvidia)), ...Arr.map(amdReadings, sample(onAmd))], byBusId);
});
