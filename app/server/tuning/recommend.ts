import { builtinPreset, estimateView, resolveObjective, resolveSpace } from '@llama-webui/presets';
import type { Diagnostic, Estimate } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import { type EstimateInput, estimate } from './estimate.ts';
import { presetContext } from './presetContext.ts';

export type RecommendInput = Omit<EstimateInput, 'objective'>;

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
  const context = presetContext({ hw: input.hw, model: input.model });
  const objective = Result.getOrThrowWith(resolveObjective({ preset, context }), defect(input.preset));
  const e = estimate({ ...input, objective });
  const space = Result.getOrThrowWith(
    resolveSpace({ preset, context: { ...context, estimate: estimateView(e) } }),
    defect(input.preset),
  );
  return { ...e, space };
};
