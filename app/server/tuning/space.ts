import {
  ctxFromArgs,
  estimatedSweepSeconds,
  expandSpace,
  itemLabel,
  type PlanItem,
  type PlanResult,
  type SweepSpec,
  type TuningHardware,
} from '@llama-webui/shared';
import type { ModelInfo } from '../models/gguf.ts';
import { cacheOf } from './estimate.ts';
import { fitOf } from './placement.ts';

export interface PlanInput {
  readonly model: ModelInfo;
  readonly hw: TuningHardware;
  readonly spec: SweepSpec;
  /** The least context of the resolved preset: the sweep's context when its server flags set no -c. */
  readonly ctxMin: number;
  readonly mmprojBytes: number;
  readonly draftBytes: number;
}

/**
 * The items of a sweep, each with the estimator's verdict; those that don't fit are dropped unless `includeUnfit`.
 * Each item is measured with the cache types llama.cpp gives it: `-ctv` defaults to f16, not to `-ctk`.
 */
export const planSweep = ({ model, hw, spec, ctxMin, mmprojBytes, draftBytes }: PlanInput): PlanResult => {
  const ctx = ctxFromArgs(spec.serverArgs) ?? ctxMin;
  const { items: all, droppedTs } = expandSpace(spec.base, spec.space);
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
