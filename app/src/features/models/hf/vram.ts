import { useMonitor } from '@/lib/monitor';

/** Total VRAM of the visible GPUs (0 without a GPU or before the first snapshot). */
export function useVramBytes(): number {
  const gpus = useMonitor((s) => s.snapshot?.allGpus);
  return (gpus ?? []).filter((g) => !g.hidden).reduce((a, g) => a + g.vramTotalBytes, 0);
}
