import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api';
import { Diagnostic, Preset, PresetInput, PresetRefusal } from '../presets.ts';
import { PresetRef } from '../tuning.ts';

/** No preset has this slug: `No preset “<slug>”`. */
export class PresetNotFound extends Schema.TaggedError<PresetNotFound, { readonly PresetNotFound: unique symbol }>()(
  'PresetNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'PresetNotFound: No preset, shipped or made here, has this slug.' },
) {}

/** Another preset has this name, case ignored: `A preset named “<name>” already exists`. */
export class PresetNameTaken extends Schema.TaggedError<PresetNameTaken, { readonly PresetNameTaken: unique symbol }>()(
  'PresetNameTaken',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'PresetNameTaken: Another preset, a shipped one included, has this name (case ignored).',
  },
) {}

/** A change to a shipped preset: `“<name>” is a shipped preset: duplicate it to change it`. */
export class PresetReadOnly extends Schema.TaggedError<PresetReadOnly, { readonly PresetReadOnly: unique symbol }>()(
  'PresetReadOnly',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'PresetReadOnly: A shipped preset cannot be changed or deleted; duplicate it to change it.',
  },
) {}

/** A source with an error: `The preset has an error on line <n>: <message>`, with every diagnostic. */
export class PresetInvalid extends Schema.TaggedError<PresetInvalid, { readonly PresetInvalid: unique symbol }>()(
  'PresetInvalid',
  { message: Schema.String, diagnostics: Schema.Array(Diagnostic) },
  {
    httpApiStatus: 422,
    description:
      'PresetInvalid: The source has an error (the message names the first one); `diagnostics` lists every error and warning with its place.',
  },
) {}

/** An imported preset sets a flag or a variable outside the allow-list: the first refusal's message, with every refusal. */
export class PresetNotAllowed extends Schema.TaggedError<
  PresetNotAllowed,
  { readonly PresetNotAllowed: unique symbol }
>()(
  'PresetNotAllowed',
  { message: Schema.String, refusals: Schema.Array(PresetRefusal) },
  {
    httpApiStatus: 422,
    description:
      'PresetNotAllowed: An imported preset sets a flag or an environment variable the allow-list of imported presets refuses; `refusals` lists each one.',
  },
) {}

/** What an estimate, a plan or a sweep answers when its preset does not resolve. */
export const PresetErrors = [PresetNotFound, PresetInvalid, PresetNotAllowed] as const;

const Created = Preset.pipe(HttpApiSchema.status(201));
const params = { slug: PresetRef };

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
        'Tuning presets written in the preset language: the five shipped ones (read-only) and those made or imported here, with CRUD, duplication, import under the allow-list and export as `.preset` files.',
    }),
  ) {}
