import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';

/** `<binary> --help` did not give a catalogue: `llama-server --help failed (<binary>)`. */
export class FlagsUnavailable extends Schema.TaggedError<
  FlagsUnavailable,
  { readonly FlagsUnavailable: unique symbol }
>()(
  'FlagsUnavailable',
  { message: Schema.String },
  { httpApiStatus: 503, description: 'FlagsUnavailable: Running `llama-server --help` failed or timed out.' },
) {}

/** A flag of llama-server, as `parseHelp` reads it from `--help`. */
export const Flag = Schema.Struct({
  /** As listed: the short form first when there is one, `--no-…` forms included. */
  names: Schema.Array(Schema.String),
  /** The value's placeholder (`N`, `FNAME`, `[on|off|auto]`…); none for a switch. */
  value: Schema.optionalKey(Schema.String),
  /** The help on one line. */
  help: Schema.String,
  /** The help section it is listed in (`common params`, `sampling params`…). */
  section: Schema.String,
}).annotate({
  identifier: 'Flag',
  description:
    'One CLI flag parsed from `llama-server --help` (names, optional value placeholder, help text and section).',
});
export type Flag = typeof Flag.Type;

/** The flags the configured llama-server accepts. */
export class FlagsApi extends HttpApiGroup.make('flags')
  .add(
    HttpApiEndpoint.get('get', '/api/flags', {
      success: Schema.Struct({ flags: Schema.Array(Flag) }),
      error: FlagsUnavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List llama-server CLI flags',
        description:
          'Returns the parsed flag catalog of the configured `llama-server` binary (cached per binary path and mtime).',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Flags',
      description: 'CLI flag catalog parsed from `llama-server --help`.',
    }),
  ) {}
