import { Schema } from 'effect';

// In a module of its own: an error of the bench and quality groups too, which the llama.cpp group imports from.

/** `llama.cpp is being compiled`, or `CMake is reading the options of llama.cpp`. */
export class LlamaBuildRunning extends Schema.TaggedError<
  LlamaBuildRunning,
  { readonly LlamaBuildRunning: unique symbol }
>()(
  'LlamaBuildRunning',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'LlamaBuildRunning: llama.cpp is being compiled, or its options are being read, which would distort a measure.',
  },
) {}
