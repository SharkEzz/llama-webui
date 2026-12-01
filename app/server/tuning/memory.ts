// The memory the estimator reckons with beyond what the shared package measures (`kvBytes`, `computeBytes`): the
// recurrent state, and what a card keeps free.
import { type BenchDevice, MiB } from '@llama-webui/shared';
import type { ModelInfo } from '../models/gguf.ts';

/** Recurrent state per sequence, independent of the context. */
export const recurrentBytes = (m: ModelInfo): number => m.ssmStateBytesPerSeq;

/** VRAM kept free on a card: CUDA/Vulkan context, fragmentation. */
export const marginBytes = (totalBytes: number): number => 512 * MiB + 0.04 * totalBytes;

/** What the estimator may fill on a device: total, minus the margin, minus the VRAM other processes hold (#26). */
export const budgetBytes = (d: BenchDevice): number => {
  const total = d.totalMib * MiB;
  return Math.max(0, total - marginBytes(total) - (d.otherUsedMib ?? 0) * MiB);
};
