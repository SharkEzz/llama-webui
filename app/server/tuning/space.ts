import {
  estimatedSweepSeconds,
  expandSpace,
  itemLabel,
  type Fit,
  type PlanItem,
  type PlanResult,
  type SweepSpec,
  validationCtx,
  type TuningHardware,
} from '@llama-webui/shared';
import { Array as Arr, Option } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { cacheOf } from './estimate.ts';
import { SERVER_UBATCH } from './memory.ts';
import { fitOf, lazyModeOf, type PlacementInput } from './placement.ts';

export interface PlanInput {
  readonly model: ModelInfo;
  readonly hw: TuningHardware;
  readonly spec: SweepSpec;
  readonly mmprojBytes: number;
  readonly draftBytes: number;
  /** The measured bandwidth of the model's disk; missing: not measured. */
  readonly diskBytesPerSec?: number | undefined;
}

const RANK: Readonly<Record<Fit['verdict'], number>> = { fits: 0, tight: 1, no: 2 };

/** The memory of a fit, on the cards then in RAM. */
const bytesOf = (fit: Fit): number => Arr.reduce(fit.vram, fit.ramBytes, (sum, d) => sum + d.bytes);

/** The fit that is harder to hold: the worse verdict, then the most memory. */
const harder = (a: Fit, b: Fit): Fit =>
  RANK[b.verdict] > RANK[a.verdict] || (RANK[b.verdict] === RANK[a.verdict] && bytesOf(b) > bytesOf(a)) ? b : a;

/**
 * The items of a sweep, each with the estimator's verdict; those that don't fit are dropped unless `includeUnfit`.
 * The verdict is that of the harder phase: llama-server at the sweep's context, or llama-bench, whose context only
 * holds the prompt but which keeps the logits of a whole micro-batch (`llama-bench.cpp`).
 * Each item is measured with the cache types llama.cpp gives it (`-ctv` defaults to f16, not to `-ctk`) and with the
 * `--lazy-mode` of the sweep's flags.
 */
export const planSweep = ({ model, hw, spec, mmprojBytes, draftBytes, diskBytesPerSec }: PlanInput): PlanResult => {
  const ctx = validationCtx(spec);
  const { items: all, droppedTs } = expandSpace(spec.base, spec.space);
  // Both phases share the verdict. Count the table if either phase keeps it resident.
  const bench = Option.getOrUndefined(lazyModeOf(spec.benchArgs)) ?? 'auto';
  const server = Option.getOrUndefined(lazyModeOf(spec.serverArgs)) ?? 'auto';
  const lazy = bench === 'off' || server === 'off' ? 'off' : bench === 'on' && server === 'on' ? 'on' : 'auto';
  // llama-bench measures the prompt, then the generation, each in a context of its own size.
  const benchCtx = Math.max(spec.p, spec.n);
  const items: Array<PlanItem> = [];
  let excluded = 0;
  for (const params of all) {
    const ub = params.ub ?? SERVER_UBATCH;
    const served: PlacementInput = {
      model,
      devices: hw.devices,
      params,
      ctx,
      kv: cacheOf(params),
      ub,
      mmprojBytes,
      draftBytes,
      ramAvailableBytes: hw.ramAvailableBytes,
      lazy,
    };
    const filled = Math.min(ub, benchCtx);
    // llama-bench loads neither the projector nor the draft model.
    const benched = { ...served, ctx: benchCtx, ub: filled, outputs: filled, mmprojBytes: 0, draftBytes: 0 };
    const fit = harder(fitOf(served), fitOf(benched));
    if (fit.verdict === 'no' && !spec.includeUnfit) {
      excluded++;
      continue;
    }
    items.push({ params, label: itemLabel(params, spec.space), fit });
  }
  return {
    items,
    excluded,
    droppedTs,
    estimatedSeconds: estimatedSweepSeconds({
      items: items.length,
      fileBytes: model.fileBytes,
      r: spec.r,
      bytesPerSec: diskBytesPerSec,
    }),
  };
};
