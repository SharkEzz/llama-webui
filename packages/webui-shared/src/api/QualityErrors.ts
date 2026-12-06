import { Schema } from 'effect';

// The errors of the quality benchmarks, in a module of their own: `QualityRunning` is also an error of the routes that
// take llama-server from a quality run (a benchmark, a sweep, the supervisor's start, switch, restart and stop), so the
// bench and server groups import it from here, and the quality group imports `BenchRunning` without a cycle.

/** A quality run holds llama-server: `A quality benchmark is running`. */
export class QualityRunning extends Schema.TaggedError<QualityRunning, { readonly QualityRunning: unique symbol }>()(
  'QualityRunning',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'QualityRunning: A quality benchmark run holds llama-server.' },
) {}

/** No quality run has this id: `Quality run not found`. */
export class QualityRunNotFound extends Schema.TaggedError<
  QualityRunNotFound,
  { readonly QualityRunNotFound: unique symbol }
>()(
  'QualityRunNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'QualityRunNotFound: No quality run exists with the given id.' },
) {}

/** The run has no item of this question: `Question not found`. */
export class QualityQuestionNotFound extends Schema.TaggedError<
  QualityQuestionNotFound,
  { readonly QualityQuestionNotFound: unique symbol }
>()(
  'QualityQuestionNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'QualityQuestionNotFound: The quality run asked no question with this id.' },
) {}

/** The run is still going: `This quality run is still running: cancel it first`. */
export class QualityRunStillRunning extends Schema.TaggedError<
  QualityRunStillRunning,
  { readonly QualityRunStillRunning: unique symbol }
>()(
  'QualityRunStillRunning',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'QualityRunStillRunning: The quality run is still executing and cannot be deleted or resumed yet.',
  },
) {}

/** The run has no item left to run: `Nothing to resume in this quality run`. */
export class QualityNothingToResume extends Schema.TaggedError<
  QualityNothingToResume,
  { readonly QualityNothingToResume: unique symbol }
>()(
  'QualityNothingToResume',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'QualityNothingToResume: Nothing to run again: only an `interrupted` or `cancelled` run, or a `done` run with `error` items, can be resumed.',
  },
) {}

/** llama-server changed since the run: `llama-server no longer runs the configuration of this quality run`. */
export class QualityConfigChanged extends Schema.TaggedError<
  QualityConfigChanged,
  { readonly QualityConfigChanged: unique symbol }
>()(
  'QualityConfigChanged',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'QualityConfigChanged: llama-server no longer runs the model, profile or configuration the run was started on.',
  },
) {}

/** The server cannot be measured (a router): `This llama-server is not supported for quality runs`. */
export class QualityServerUnsupported extends Schema.TaggedError<
  QualityServerUnsupported,
  { readonly QualityServerUnsupported: unique symbol }
>()(
  'QualityServerUnsupported',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'QualityServerUnsupported: The llama-server that answers cannot run a quality benchmark (router mode).',
  },
) {}

/** The run is not the current one: `This quality run is not running`. */
export class QualityRunNotRunning extends Schema.TaggedError<
  QualityRunNotRunning,
  { readonly QualityRunNotRunning: unique symbol }
>()(
  'QualityRunNotRunning',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'QualityRunNotRunning: The specified quality run is not currently active.' },
) {}

/** Two runs that cannot be compared: `Runs of different benchmarks or prompts cannot be compared`. */
export class QualityNotComparable extends Schema.TaggedError<
  QualityNotComparable,
  { readonly QualityNotComparable: unique symbol }
>()(
  'QualityNotComparable',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'QualityNotComparable: The two runs are of different benchmarks or prompt versions.',
  },
) {}

/**
 * What was read for a benchmark's dataset does not make questions, or its file on the disk is not a dataset: the error
 * a run saves (`error.tag`), and the refusal of a resume whose dataset is read at the request.
 */
export class DatasetInvalid extends Schema.TaggedError<DatasetInvalid, { readonly DatasetInvalid: unique symbol }>()(
  'DatasetInvalid',
  { message: Schema.String },
  {
    httpApiStatus: 502,
    description:
      'DatasetInvalid: The dataset of the benchmark, as downloaded from Hugging Face or cached on the disk, does not make questions.',
  },
) {}
