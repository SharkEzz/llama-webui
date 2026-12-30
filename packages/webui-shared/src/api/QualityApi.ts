import { Array as Arr, Schema, SchemaTransformation } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api';
import {
  QualityBenchmark,
  QualityBenchmarkEntry,
  QualityComparison,
  QualityEstimate,
  QualityLive,
  QualityOutcome,
  QualityQuestionView,
  QualityRun,
  QualityRunRequest,
} from '../quality.ts';
import { BenchRunning, ExternalServerRunning } from './BenchApi.ts';
import { HubErrors } from './HfApi.ts';
import { LlamaBuildRunning } from './LlamaBuildErrors.ts';
import { IdParam, QuestionIdParam } from './params.ts';
import {
  DatasetInvalid,
  QualityConfigChanged,
  QualityNotComparable,
  QualityNothingToResume,
  QualityQuestionNotFound,
  QualityRunning,
  QualityRunNotFound,
  QualityRunNotRunning,
  QualityRunStillRunning,
} from './QualityErrors.ts';
import { ServerNotReady } from './ServerApi.ts';

const params = { id: IdParam };

/** The refusals of anything that starts a quality run: a run or a benchmark going, no server, an external one. */
const QualityStartErrors = [
  QualityRunning,
  BenchRunning,
  LlamaBuildRunning,
  ServerNotReady,
  ExternalServerRunning,
] as const;

const required = { messageMissingKey: 'required' };
const SAMPLES = 'samples: 1, 2, 4 or 8';

/** Two runs to compare, by id: `b` against `a`. */
export const QualityCompareQuery = Schema.Struct({
  a: IdParam.pipe(Schema.annotateKey(required)),
  b: IdParam.pipe(Schema.annotateKey(required)),
}).annotate({ identifier: 'QualityCompareQuery', description: 'The ids of the two runs: `b` is compared with `a`.' });
export type QualityCompareQuery = typeof QualityCompareQuery.Type;

/** A run to estimate: its benchmark, its questions and its samples per question (1 by default). */
export const QualityEstimateQuery = Schema.Struct({
  benchmark: QualityBenchmark.pipe(Schema.annotateKey(required)),
  size: IdParam.pipe(Schema.annotateKey(required)),
  samples: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^\d+$/, { message: SAMPLES })).pipe(
      Schema.decodeTo(
        Schema.Int.check(Schema.makeFilter((n) => Arr.contains([1, 2, 4, 8], n) || SAMPLES)),
        SchemaTransformation.numberFromString,
      ),
    ),
  ),
}).annotate({
  identifier: 'QualityEstimateQuery',
  description:
    'The run to estimate: its benchmark, its number of questions and its samples per question (1 by default).',
});
export type QualityEstimateQuery = typeof QualityEstimateQuery.Type;

/** The quality benchmarks: the catalogue, the runs, a run with its items, its cancel, resume and deletion, a comparison and an estimate. */
export class QualityApi extends HttpApiGroup.make('quality')
  .add(
    HttpApiEndpoint.get('benchmarks', '/api/quality/benchmarks', {
      success: Schema.Array(QualityBenchmarkEntry),
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List quality benchmarks',
        description:
          'Returns the benchmark catalogue (label, offered sizes, default size, gated) with the state of each dataset: `cached`, `download`, or `token-required` when the dataset is gated and no Hugging Face token is found.',
      }),
    ),
    HttpApiEndpoint.get('runs', '/api/quality/runs', {
      success: Schema.Struct({ runs: Schema.Array(QualityRun), live: Schema.NullOr(QualityLive) }),
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List quality runs',
        description: 'Returns every quality run newest first, with the `live` progress of the run in progress.',
      }),
    ),
    HttpApiEndpoint.post('start', '/api/quality/runs', {
      payload: QualityRunRequest,
      success: QualityRun.pipe(HttpApiSchema.status(202)),
      error: QualityStartErrors,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Start a quality run',
        description:
          'Starts a quality benchmark on the running llama-server, without restarting it (an external one is refused: `409 ExternalServerRunning`): the run is saved `preparing` and runs in the background (`202 Accepted`), publishing `quality-run` and `quality-progress` over `/ws`. `size` must be one of the sizes the benchmark offers (`400 RequestInvalid`).',
      }),
    ),
    HttpApiEndpoint.get('get', '/api/quality/runs/:id', {
      params,
      success: Schema.Struct({ run: QualityRun }),
      error: QualityRunNotFound,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Get a quality run',
        description:
          'Returns one quality run with its settings, server, counts and score; its items are read through `outcomes` and `questions`.',
      }),
    ),
    HttpApiEndpoint.get('outcomes', '/api/quality/runs/:id/outcomes', {
      params,
      success: Schema.Struct({ outcomes: Schema.Array(QualityOutcome) }),
      error: QualityRunNotFound,
    }).annotateMerge(
      OpenApi.annotations({
        summary: "List a quality run's outcomes",
        description:
          "Returns every item of a quality run (one per question and sample) without its reply, with its question's subject: in the order of the dataset when the run's dataset version is on the disk, else in the order they were written, `category` null.",
      }),
    ),
    HttpApiEndpoint.get('question', '/api/quality/runs/:id/questions/:questionId', {
      params: { id: IdParam, questionId: QuestionIdParam },
      success: QualityQuestionView,
      error: [QualityRunNotFound, QualityQuestionNotFound],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Get one question of a quality run',
        description:
          "Returns one question of a quality run as the model was asked it (text, choices in the order of the prompt, right letter) with each of its samples and their replies; `question` is null when the run's dataset version is not on the disk. Read from the cached dataset only, never downloaded.",
      }),
    ),
    HttpApiEndpoint.delete('remove', '/api/quality/runs/:id', {
      params,
      error: [QualityRunNotFound, QualityRunStillRunning],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Delete a quality run',
        description:
          'Deletes a quality run that is not running, with its items, and broadcasts `quality-deleted` (`204 No Content`).',
      }),
    ),
    HttpApiEndpoint.post('cancel', '/api/quality/runs/:id/cancel', {
      params,
      error: [QualityRunNotFound, QualityRunNotRunning],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Cancel the running quality run',
        description:
          'Saves the run in progress `cancelled`, stops its requests and waits for its end (`204 No Content`); its finished items are kept.',
      }),
    ),
    HttpApiEndpoint.post('resume', '/api/quality/runs/:id/resume', {
      params,
      success: QualityRun.pipe(HttpApiSchema.status(202)),
      error: [
        ...QualityStartErrors,
        QualityRunNotFound,
        QualityRunStillRunning,
        QualityNothingToResume,
        QualityConfigChanged,
        ...HubErrors,
        DatasetInvalid,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Resume a quality run',
        description:
          'Runs again the missing and `error` items of an `interrupted` or `cancelled` run, or the `error` items of a `done` one, on the same server configuration, prompts and dataset (`202 Accepted`). A run whose dataset version is recorded reads its dataset at the request: a dataset that cannot be read refuses the resume with its error (`HfUnreachable`, `HfGated`, `DatasetInvalid`…) and leaves the run as it was.',
      }),
    ),
    HttpApiEndpoint.get('compare', '/api/quality/compare', {
      query: QualityCompareQuery,
      success: QualityComparison,
      error: [QualityRunNotFound, QualityNotComparable],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Compare two quality runs',
        description:
          'Compares run `b` with run `a` on the questions both scored: the mean paired difference with its 95 % interval, whether it is significant, whether the two runs sampled differently and whether they were asked from different dataset versions. Both runs must be of the same benchmark and prompt version.',
      }),
    ),
    HttpApiEndpoint.get('estimate', '/api/quality/estimate', {
      query: QualityEstimateQuery,
      success: QualityEstimate,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Estimate a quality run',
        description:
          'Estimates the duration of a run on the llama-server that serves: the tokens per answer and the throughput of the newest `done` run of the benchmark on its model, else the default tokens and the `tg` of its newest speed benchmark times the server’s slots; `seconds` is null when no throughput is known.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Quality benchmarks',
      description:
        'Quality benchmarks (GPQA Diamond, MMLU-Pro) run on the llama-server already serving. One run at a time, never during a speed benchmark or sweep; broadcasts `quality-run`, `quality-progress` and `quality-deleted` over `/ws`.',
    }),
  ) {}
