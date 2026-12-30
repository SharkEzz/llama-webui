import { Schema } from 'effect';

// In a module of its own: an error of the bench and quality groups too, which the llama.cpp group imports from.

/** llama.cpp is being compiled: `llama.cpp is being compiled`. */
export class LlamaBuildRunning extends Schema.TaggedError<
  LlamaBuildRunning,
  { readonly LlamaBuildRunning: unique symbol }
>()(
  'LlamaBuildRunning',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'LlamaBuildRunning: A build of llama.cpp is in progress, which would distort a measure.',
  },
) {}
