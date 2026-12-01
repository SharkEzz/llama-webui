import { compile, refusedNames } from '@llama-webui/presets';
import { Api, type PresetEvaluation, slugOf } from '@llama-webui/shared';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { textAttachment } from '../http/attachment.ts';
import { loadTuningInputs } from '../tuning/inputs.ts';
import { presetContext } from '../tuning/presetContext.ts';
import { evaluatePreset } from '../tuning/recommend.ts';
import { TuningHardware } from '../tuning/TuningHardware.ts';
import { PresetFetch } from './PresetFetch.ts';
import { Presets } from './Presets.ts';

/** What loading the inputs of a tuning request takes, the hardware apart. */
type Taken = Exclude<Effect.Services<ReturnType<typeof loadTuningInputs>>, TuningHardware>;

/**
 * The endpoints of `/api/tuning/presets`, on the `Presets` service; the context and the evaluation of a source load
 * the model and the machine as an estimate does.
 */
export const PresetsHandlers = HttpApiBuilder.group(
  Api,
  'presets',
  Effect.fn(function* (handlers) {
    const presets = yield* Presets;
    const fetcher = yield* PresetFetch;
    const hardware = yield* TuningHardware;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Taken>();
    const inputs = (files: {
      readonly modelPath: string;
      readonly mmprojPath?: string | null | undefined;
      readonly draftPath?: string | null | undefined;
    }) =>
      loadTuningInputs(files).pipe(Effect.provideService(TuningHardware, hardware), Effect.provideContext(services));

    return handlers
      .handle('list', () => presets.list)
      .handle('create', ({ payload }) => presets.create(payload.source))
      .handle('importOne', ({ payload }) => presets.importFile(payload.source))
      .handle('fetchOne', ({ payload }) => fetcher.fetch(payload.url))
      .handle('context', ({ query }) =>
        Effect.map(inputs({ modelPath: query.model, mmprojPath: query.mmproj, draftPath: query.draft }), presetContext),
      )
      .handle('evaluate', ({ payload }) =>
        Effect.gen(function* () {
          const { model, mmproj, draft, hw, software } = yield* inputs(payload);
          const compiled = compile(payload.source);
          if (!compiled.ok) {
            const failed: PresetEvaluation = {
              diagnostics: compiled.diagnostics,
              refusals: [],
              objective: null,
              pins: null,
              estimate: null,
              score: null,
            };
            return failed;
          }
          const held = payload.held === true;
          // A flag or a variable the list does not name: refused before its value is read
          const names = held ? refusedNames(compiled.emits) : [];
          const e = evaluatePreset({
            model,
            hw,
            software,
            preset: { id: slugOf(compiled.name), compiled, held },
            mmprojBytes: mmproj,
            draftBytes: draft,
            pinned: payload.pinned,
          });
          return { ...e, refusals: [...names, ...e.refusals], estimate: names.length > 0 ? null : e.estimate };
        }).pipe(Effect.withSpan('PresetsHandlers.evaluate')),
      )
      .handle('get', ({ params }) => presets.get(params.slug))
      .handle('update', ({ params, payload }) => presets.update({ slug: params.slug, source: payload.source }))
      .handle('remove', ({ params }) => presets.remove(params.slug))
      .handle('duplicate', ({ params }) => presets.duplicate(params.slug))
      .handle('exportOne', ({ params }) =>
        Effect.map(presets.get(params.slug), (preset) =>
          textAttachment({ filename: `${preset.slug}.preset`, body: preset.source }),
        ),
      );
  }),
);
