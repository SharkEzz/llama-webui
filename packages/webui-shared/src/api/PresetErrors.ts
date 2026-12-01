// The errors of the tuning presets, apart from their group: the estimate, the plan and the sweeps answer them too.
import { Schema } from 'effect';
import { Diagnostic, PresetRefusal } from '../presets.ts';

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

/** A preset link that gives no preset file: `Could not fetch the preset: <why>`. */
export class PresetFetchFailed extends Schema.TaggedError<
  PresetFetchFailed,
  { readonly PresetFetchFailed: unique symbol }
>()(
  'PresetFetchFailed',
  { message: Schema.String },
  {
    httpApiStatus: 502,
    description:
      'PresetFetchFailed: The link could not be read as a preset file: the status it answered, a redirect away from raw GitHub and gist links or more than 3, a body over 256 KiB or not UTF-8 text, no answer in 10 s, or a host unreachable.',
  },
) {}

/** What an estimate, a plan or a sweep answers when its preset does not resolve. */
export const PresetErrors = [PresetNotFound, PresetInvalid, PresetNotAllowed] as const;
