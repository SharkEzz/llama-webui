import { Effect } from 'effect';
import { checkModelPaths } from '../models/allowedPath.ts';
import { checkPathForm, draftBytes, loadModel, mmprojBytes } from './models.ts';
import { readSoftware } from './software.ts';
import { TuningHardware } from './TuningHardware.ts';

/**
 * The model, the sizes of its projector and draft model, the hardware and the configured llama.cpp: read together
 * once the paths are allowed.
 */
export const loadTuningInputs = Effect.fn('tuning.loadTuningInputs')(function* (files: {
  readonly modelPath: string;
  readonly mmprojPath?: string | null | undefined;
  readonly draftPath?: string | null | undefined;
}) {
  const hardware = yield* TuningHardware;
  yield* checkPathForm(files.modelPath);
  yield* checkModelPaths(files);
  return yield* Effect.all(
    {
      model: loadModel(files.modelPath),
      mmproj: mmprojBytes(files.mmprojPath),
      draft: draftBytes(files.draftPath),
      hw: hardware.read,
      software: readSoftware,
    },
    { concurrency: 'unbounded' },
  );
});
