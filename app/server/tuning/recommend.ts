import {
  builtinPreset,
  estimateView,
  refusedNames,
  refusedValues,
  resolveEmits,
  resolveObjective,
  resolvePins,
  resolveSpace,
  snapshot,
} from '@llama-webui/presets';
import type {
  Diagnostic,
  Estimate,
  EstimateView,
  PresetEvaluation,
  PresetId,
  PresetRefusal,
  PresetSnapshot,
  TuningHardware,
} from '@llama-webui/shared';
import { Array as Arr, Order, Result } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import type { PresetUse } from '../presets/Presets.ts';
import { type EstimateInput, estimate } from './estimate.ts';
import { presetContext } from './presetContext.ts';
import type { SoftwareInfo } from './software.ts';

/** What the estimator takes, but the preset in place of its objective, and the configured llama.cpp the preset reads. */
export type RecommendInput = Omit<EstimateInput, 'objective' | 'preset'> & {
  readonly software: SoftwareInfo;
  readonly preset: PresetUse;
};

/** Why a preset does not resolve on this machine and model. */
export type Unresolved = Pick<PresetEvaluation, 'diagnostics' | 'refusals'>;

const bySpan = Order.combine(
  Order.mapInput(Order.Number, (d: Diagnostic) => d.line),
  Order.mapInput(Order.Number, (d: Diagnostic) => d.column),
);

const keyOf = (d: Diagnostic) => `${d.severity} ${d.line}:${d.column}:${d.length} ${d.message}`;

/** The errors of a result, none when it succeeded. */
const errorsOf = <A>(r: Result.Result<A, ReadonlyArray<Diagnostic>>): ReadonlyArray<Diagnostic> =>
  Result.isFailure(r) ? r.failure : [];

/**
 * Every stage of a preset on a machine and a model: the objective and the pins, then the estimate under them (the
 * user's pins over the preset's), then the flags, the variables and the search space around that estimate, and the
 * score a sweep would keep. What resolved is kept beside what did not.
 */
export const evaluatePreset = (input: RecommendInput): PresetEvaluation => {
  const preset = input.preset.compiled;
  const context = presetContext({ hw: input.hw, model: input.model, software: input.software });
  const objective = resolveObjective({ preset, context });
  const pins = resolvePins({ preset, context });
  const score = snapshot({ id: input.preset.id, preset, context });
  let estimated: Estimate | null = null;
  // What the flags, the variables and the search space read of the estimate, kept when they fail (the editor's hover)
  let around: EstimateView | null = null;
  // An imported preset's flags and variables the list does not name (any more): refused before their values are read
  let refusals: ReadonlyArray<PresetRefusal> = input.preset.held ? refusedNames(preset.emits) : [];
  const stage2: Array<Diagnostic> = [];
  if (Result.isSuccess(objective) && Result.isSuccess(pins)) {
    const e = estimate({
      ...input,
      preset: input.preset.id,
      objective: objective.success,
      pinned: { ...pins.success, ...input.pinned },
    });
    around = estimateView(e);
    const emits = resolveEmits({ preset, context: { ...context, estimate: around } });
    const space = resolveSpace({ preset, context: { ...context, estimate: around } });
    stage2.push(...errorsOf(emits), ...errorsOf(space));
    if (Result.isSuccess(emits) && input.preset.held) refusals = [...refusals, ...refusedValues(emits.success)];
    if (Result.isSuccess(emits) && Result.isSuccess(space) && refusals.length === 0) {
      estimated = {
        ...e,
        space: space.success,
        emits: { pins: pins.success, flags: emits.success.entries, env: emits.success.env },
      };
    }
  }
  const resolution = Arr.sort([...errorsOf(objective), ...errorsOf(pins), ...stage2, ...errorsOf(score)], bySpan);
  const seen = new Set<string>();
  const diagnostics: Array<Diagnostic> = [];
  for (const d of [...preset.diagnostics, ...resolution]) {
    if (seen.has(keyOf(d))) continue;
    seen.add(keyOf(d));
    diagnostics.push(d);
  }
  return {
    diagnostics,
    refusals,
    objective: Result.getOrNull(objective),
    pins: Result.getOrNull(pins),
    estimate: estimated,
    score: Result.isSuccess(score) ? score.success.score : null,
    machine: context,
    around,
  };
};

/** The estimate under a preset, or why the preset does not resolve here: an error, or a value the allow-list refuses. */
export const recommend = (input: RecommendInput): Result.Result<Estimate, Unresolved> => {
  const { diagnostics, refusals, estimate: e } = evaluatePreset(input);
  if (e !== null && refusals.length === 0 && !Arr.some(diagnostics, (d) => d.severity === 'error')) {
    return Result.succeed(e);
  }
  return Result.fail({ diagnostics, refusals });
};

/** What a sweep keeps of a preset, resolved on this machine and model: its id, name, minimum context and score. */
export const presetSnapshot = (o: {
  readonly preset: PresetUse;
  readonly hw: TuningHardware;
  readonly model: ModelInfo;
  readonly software: SoftwareInfo;
}): Result.Result<PresetSnapshot, ReadonlyArray<Diagnostic>> =>
  snapshot({
    id: o.preset.id,
    preset: o.preset.compiled,
    context: presetContext({ hw: o.hw, model: o.model, software: o.software }),
  });

/** A shipped preset as a `PresetUse`. */
export const shippedUse = (id: PresetId): PresetUse => ({ id, compiled: builtinPreset(id).compiled, held: false });
