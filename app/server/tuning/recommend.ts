import { builtinPreset, estimateView, resolveObjective, resolveSpace, snapshot } from '@llama-webui/presets';
import type { Diagnostic, Estimate, PresetId, PresetSnapshot, TuningHardware } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { type EstimateInput, estimate } from './estimate.ts';
import { presetContext } from './presetContext.ts';
import type { SoftwareInfo } from './software.ts';

/** What the estimator takes, but the objective the preset gives, and the configured llama.cpp the preset reads. */
export type RecommendInput = Omit<EstimateInput, 'objective'> & { readonly software: SoftwareInfo };

/** A shipped preset that does not resolve is a defect of the preset, not of the request. */
const defect =
  (id: string) =>
  (failure: ReadonlyArray<Diagnostic>): Error =>
    new Error(
      `the shipped preset ${id} does not resolve: ${Option.match(Arr.head(failure), {
        onNone: () => 'no diagnostic',
        onSome: (d) => d.message,
      })}`,
    );

/** The shipped preset resolved on this machine and model, the estimate under its objective, its search space. */
export const recommend = (input: RecommendInput): Estimate => {
  const preset = builtinPreset(input.preset).compiled;
  const context = presetContext({ hw: input.hw, model: input.model, software: input.software });
  const objective = Result.getOrThrowWith(resolveObjective({ preset, context }), defect(input.preset));
  const e = estimate({ ...input, objective });
  const space = Result.getOrThrowWith(
    resolveSpace({ preset, context: { ...context, estimate: estimateView(e) } }),
    defect(input.preset),
  );
  return { ...e, space };
};

/** What a sweep keeps of the shipped preset, resolved on this machine and model: its id, name, minimum context, score. */
export const shippedSnapshot = (o: {
  readonly preset: PresetId;
  readonly hw: TuningHardware;
  readonly model: ModelInfo;
  readonly software: SoftwareInfo;
}): PresetSnapshot =>
  Result.getOrThrowWith(
    snapshot({
      id: o.preset,
      preset: builtinPreset(o.preset).compiled,
      context: presetContext({ hw: o.hw, model: o.model, software: o.software }),
    }),
    defect(o.preset),
  );
