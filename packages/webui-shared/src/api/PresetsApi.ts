import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api';
import {
  Preset,
  PresetEvaluateRequest,
  PresetEvaluation,
  PresetFetched,
  PresetFetchRequest,
  PresetInput,
  PresetMachine,
} from '../presets.ts';
import { PresetRef } from '../tuning.ts';
import {
  PresetFetchFailed,
  PresetInvalid,
  PresetNameTaken,
  PresetNotAllowed,
  PresetNotFound,
  PresetReadOnly,
} from './PresetErrors.ts';
import { ModelLoadErrors } from './TuningApi.ts';

const Created = Preset.pipe(HttpApiSchema.status(201));
const params = { slug: PresetRef };

/** The query of the context: the model, and its projector and draft model when the profile has them. */
export const PresetContextQuery = Schema.Struct({
  model: Schema.String,
  mmproj: Schema.optionalKey(Schema.String),
  draft: Schema.optionalKey(Schema.String),
});

/** The tuning presets: the shipped ones and those made or imported here. */
export class PresetsApi extends HttpApiGroup.make('presets')
  .add(
    HttpApiEndpoint.get('list', '/api/tuning/presets', { success: Schema.Array(Preset) }).annotateMerge(
      OpenApi.annotations({
        summary: 'List tuning presets',
        description:
          'Returns the five shipped presets in their order, then the presets made or imported here sorted by name. Each carries its source compiled when it is read: a stored source that no longer compiles is listed with its diagnostics.',
      }),
    ),
    HttpApiEndpoint.post('create', '/api/tuning/presets', {
      payload: PresetInput,
      success: Created,
      error: [PresetInvalid, PresetNameTaken],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Create a tuning preset',
        description:
          'Saves a new preset of origin `local` from its source. The source must compile without an error; its name (from its `preset` statement, 80 characters at most) must be free, case ignored, shipped names included. The slug comes from the name and never changes.',
      }),
    ),
    HttpApiEndpoint.post('importOne', '/api/tuning/presets/import', {
      payload: PresetInput,
      success: Created,
      error: [PresetInvalid, PresetNotAllowed],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Import a tuning preset',
        description:
          'Saves a preset file of origin `file`, held to the allow-list of imported presets (flags from a closed list, variables by exact name, every `LLAMA_ARG_*` refused). A taken name becomes `<name> (copy)`, `<name> (copy 2)`…',
      }),
    ),
    HttpApiEndpoint.post('fetchOne', '/api/tuning/presets/fetch', {
      payload: PresetFetchRequest,
      success: PresetFetched,
      error: PresetFetchFailed,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Fetch a tuning preset by its link',
        description:
          'Reads a raw GitHub or gist link (`https://raw.githubusercontent.com/…` or `https://gist.githubusercontent.com/…`, pasted as is) for review, nothing saved: the address read and its text. Within 10 s, 3 redirects at most and each to such a link, 256 KiB at most, UTF-8 text only, through the proxy of the environment. The text is then imported with `POST /api/tuning/presets/import`.',
      }),
    ),
    HttpApiEndpoint.get('context', '/api/tuning/preset-context', {
      query: PresetContextQuery,
      success: PresetMachine,
      error: ModelLoadErrors,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Read what a preset reads',
        description:
          'Outside `/api/tuning/presets/` so that no slug (`context` is a shipped one) is shadowed. Returns what a preset reads before the estimate on this machine and a model (with its projector and draft model): the devices, the cards, the CPU, the RAM, the model and the configured llama.cpp and llama-webui. The model is loaded as an estimate loads it, and answers the same errors.',
      }),
    ),
    HttpApiEndpoint.post('evaluate', '/api/tuning/preset-evaluation', {
      payload: PresetEvaluateRequest,
      success: PresetEvaluation,
      error: ModelLoadErrors,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Evaluate a preset source',
        description:
          'Outside `/api/tuning/presets/` so that no slug is shadowed. Resolves a source on this machine and a model, nothing written: its diagnostics and refusals, then its objective, its pins, the estimate with what it sets, and the score a sweep would keep, each null when it fails. A source that does not compile answers 200 with its diagnostics; only the model answers an error.',
      }),
    ),
    HttpApiEndpoint.get('get', '/api/tuning/presets/:slug', {
      params,
      success: Preset,
      error: PresetNotFound,
    }).annotateMerge(
      OpenApi.annotations({ summary: 'Get a tuning preset', description: 'Returns one preset by slug.' }),
    ),
    HttpApiEndpoint.put('update', '/api/tuning/presets/:slug', {
      params,
      payload: PresetInput,
      success: Preset,
      error: [PresetNotFound, PresetReadOnly, PresetInvalid, PresetNameTaken, PresetNotAllowed],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Replace a tuning preset',
        description:
          'Replaces the source of a preset made or imported here; its slug and origin stay. A shipped preset is read-only, and an imported one stays held to the allow-list.',
      }),
    ),
    HttpApiEndpoint.delete('remove', '/api/tuning/presets/:slug', {
      params,
      error: [PresetNotFound, PresetReadOnly],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Delete a tuning preset',
        description:
          'Deletes a preset made or imported here (`204 No Content`); a sweep keeps the snapshot of its preset. A shipped preset is read-only.',
      }),
    ),
    HttpApiEndpoint.post('duplicate', '/api/tuning/presets/:slug/duplicate', {
      params,
      success: Created,
      error: PresetNotFound,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Duplicate a tuning preset',
        description:
          'Copies any preset, a shipped one included, as a preset of origin `local` named `<name> (copy)`, `<name> (copy 2)`…, and returns `201`.',
      }),
    ),
    HttpApiEndpoint.get('exportOne', '/api/tuning/presets/:slug/export', {
      params,
      success: Schema.String.pipe(HttpApiSchema.asText()),
      error: PresetNotFound,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Export a tuning preset',
        description:
          "Downloads the source of a preset as it is stored, as a text attachment (`Content-Disposition: attachment; filename*=UTF-8''<slug>.preset`).",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Tuning presets',
      description:
        'Tuning presets written in the preset language: the five shipped ones (read-only) and those made or imported here, with CRUD, duplication, import under the allow-list (from a file or a raw GitHub or gist link), export as `.preset` files, and their evaluation on this machine and a model.',
    }),
  ) {}
