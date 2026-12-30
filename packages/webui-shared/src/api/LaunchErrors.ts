import { Schema } from 'effect';

// In a module of its own: an error of the server, bench and sweeps groups, which import from each other.

/**
 * A stored variable of the profile, the settings or the run adds what no field shows: `The variables of the
 * profile set LLAMA_ARG_MMPROJ, which llama-webui manages: …`. Nothing was stopped nor started.
 */
export class VariableReserved extends Schema.TaggedError<
  VariableReserved,
  { readonly VariableReserved: unique symbol }
>()(
  'VariableReserved',
  {
    message: Schema.String,
    /** The names of the variables to remove. */
    variables: Schema.Array(Schema.String),
  },
  {
    httpApiStatus: 409,
    description:
      'VariableReserved: A stored environment variable (`LLAMA_ARG_MMPROJ`…) adds a projector, a draft model or a speculative type the profile does not show. A running server is kept.',
  },
) {}
