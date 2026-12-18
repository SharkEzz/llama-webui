import {
  estimatedSweepSeconds,
  expandSpace,
  itemLabel,
  type PlanItem,
  type PlanResult,
  type SweepSpec,
  sweepCtx,
  type TuningHardware,
} from '@llama-webui/shared';
import { Option } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { cacheOf } from './estimate.ts';
import { fitOf, lazyModeOf } from './placement.ts';

export interface PlanInput {
  readonly model: ModelInfo;
  readonly hw: TuningHardware;
  readonly spec: SweepSpec;
  readonly mmprojBytes: number;
  readonly draftBytes: number;
}

/**
 * The items of a sweep, each with the estimator's verdict; those that don't fit are dropped unless `includeUnfit`.
 * Each item is measured with the cache types llama.cpp gives it (`-ctv` defaults to f16, not to `-ctk`) and with the
 * `--lazy-mode` of the sweep's flags.
 */
export const planSweep = ({ model, hw, spec, mmprojBytes, draftBytes }: PlanInput): PlanResult => {
  const ctx = sweepCtx(spec);
  const { items: all, droppedTs } = expandSpace(spec.base, spec.space);
  // Both phases share the verdict. Count the table if either phase keeps it resident.
  const bench = Option.getOrUndefined(lazyModeOf(spec.benchArgs)) ?? 'auto';
  const server = Option.getOrUndefined(lazyModeOf(spec.serverArgs)) ?? 'auto';
  const lazy = bench === 'off' || server === 'off' ? 'off' : bench === 'on' && server === 'on' ? 'on' : 'auto';
  const items: Array<PlanItem> = [];
  let excluded = 0;
  for (const params of all) {
    const fit = fitOf({
      model,
      devices: hw.devices,
      params,
      ctx,
      kv: cacheOf(params),
      ub: params.ub ?? 512,
      mmprojBytes,
      draftBytes,
      ramAvailableBytes: hw.ramAvailableBytes,
      lazy,
    });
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
    estimatedSeconds: estimatedSweepSeconds({ items: items.length, fileBytes: model.fileBytes, r: spec.r }),
  };
};
