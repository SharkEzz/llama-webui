import { Array as Arr, Schema } from 'effect';
import { dual } from 'effect/Function';

/** L3 and L4 add `aime-2025` and `ifeval`. */
export const QualityBenchmark = Schema.Literals(['gpqa-diamond', 'mmlu-pro']).annotate({
  identifier: 'QualityBenchmark',
  description: 'A quality benchmark.',
  message: 'unknown benchmark',
});
export type QualityBenchmark = typeof QualityBenchmark.Type;

export const QualityRunStatus = Schema.Literals([
  'preparing',
  'running',
  'done',
  'cancelled',
  'interrupted',
  'failed',
]).annotate({ identifier: 'QualityRunStatus', description: 'Execution status of a quality benchmark run.' });
export type QualityRunStatus = typeof QualityRunStatus.Type;

/** `unparsed` and `truncated` count wrong and are counted apart; `error` (the request failed) is out of the score. */
export const QualityItemStatus = Schema.Literals(['correct', 'wrong', 'unparsed', 'truncated', 'error']).annotate({
  identifier: 'QualityItemStatus',
  description: 'The outcome of one sample of one question.',
});
export type QualityItemStatus = typeof QualityItemStatus.Type;

export const QualitySamples = Schema.Literals([1, 2, 4, 8]).annotate({
  identifier: 'QualitySamples',
  description: 'Samples drawn per question.',
  message: 'samples: 1, 2, 4 or 8',
});
export type QualitySamples = typeof QualitySamples.Type;

const Whole = (label: string) =>
  Schema.Number.annotate({ message: 'expected a number' }).check(
    Schema.isFinite({ message: 'expected a number' }),
    Schema.isInt({ message: `${label}: expected an integer` }),
  );
const IntAtLeast = (label: string, minimum: number) =>
  Whole(label).check(Schema.isGreaterThanOrEqualTo(minimum, { message: `${label}: at least ${minimum}` }));
const IntBetween = (label: string, minimum: number, maximum: number) =>
  Whole(label).check(
    Schema.isBetween({ minimum, maximum }, { message: `${label}: between ${minimum} and ${maximum}` }),
  );

/** The most questions asked at once, and the highest temperature. */
export const MAX_CONCURRENCY = 64;
export const MAX_TEMPERATURE = 2;

/** The sampling settings of a run as a person sets them; a missing key = the server's value (the profile's). */
export const QualitySampling = Schema.Struct({
  maxTokens: Schema.optionalKey(IntAtLeast('Max tokens', 1)),
  temperature: Schema.optionalKey(
    Schema.Number.annotate({ message: 'expected a number' }).check(
      Schema.isFinite({ message: 'expected a number' }),
      Schema.isBetween(
        { minimum: 0, maximum: MAX_TEMPERATURE },
        { message: `Temperature: between 0 and ${MAX_TEMPERATURE}` },
      ),
    ),
  ),
  seed: Schema.optionalKey(Whole('Seed')),
}).annotate({
  identifier: 'QualitySampling',
  description: 'Sampling settings sent with every request of a run; a missing key leaves the server’s value.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type QualitySampling = typeof QualitySampling.Type;

/** The sampling settings as they are stored: the keys of `QualitySampling` without its rules (a reply carries what is stored). */
export const QualitySamplingStored = Schema.Struct({
  maxTokens: Schema.optionalKey(Schema.Int),
  temperature: Schema.optionalKey(Schema.Finite),
  seed: Schema.optionalKey(Schema.Int),
}).annotate({
  identifier: 'QualitySamplingStored',
  description: 'The sampling settings sent with the requests of a run.',
}) satisfies Schema.Codec<QualitySampling>;
export type QualitySamplingStored = typeof QualitySamplingStored.Type;

export interface QualityBenchmarkInfo {
  readonly label: string;
  /** The sizes the form offers, the last being the whole dataset. */
  readonly sizes: ReadonlyArray<number>;
  readonly defaultSize: number;
  /** The default `max_tokens`, before the slot's `n_ctx` caps it. */
  readonly maxTokens: number;
  /** The dataset needs a Hugging Face token whose owner accepted its terms. */
  readonly gated: boolean;
  /** The choices are shuffled per question, the same way on every run (GPQA lists the right one first). */
  readonly shuffleChoices: boolean;
  /** The Hugging Face dataset repository. */
  readonly source: string;
}

export const QUALITY_CATALOGUE: Record<QualityBenchmark, QualityBenchmarkInfo> = {
  'gpqa-diamond': {
    label: 'GPQA Diamond',
    sizes: [50, 100, 198],
    defaultSize: 100,
    maxTokens: 16_384,
    gated: true,
    shuffleChoices: true,
    source: 'Idavidrein/gpqa',
  },
  'mmlu-pro': {
    label: 'MMLU-Pro',
    sizes: [200, 500, 1000, 12_032],
    defaultSize: 200,
    maxTokens: 16_384,
    gated: false,
    shuffleChoices: false,
    source: 'TIGER-Lab/MMLU-Pro',
  },
};

/** Why `size` is not one `benchmark` offers, if it is not: `size must be one of 50, 100, 198`. */
const sizeIssue = (request: { readonly benchmark: QualityBenchmark; readonly size: number }): string | null => {
  const { sizes } = QUALITY_CATALOGUE[request.benchmark];
  // Plain digits: a thousands separator inside a comma-separated list would read as two sizes.
  return Arr.contains(sizes, request.size) ? null : `size must be one of ${Arr.join(Arr.map(sizes, String), ', ')}`;
};

/**
 * The body that starts a run (strict: an unknown key is refused), `size` one of the sizes its benchmark offers (the
 * issue is on `size`; a check of the struct, so the typed client refuses it before sending, as the server does).
 */
export const QualityRunRequest = Schema.Struct({
  benchmark: QualityBenchmark.annotateKey({ messageMissingKey: 'required' }),
  size: IntAtLeast('Size', 1).annotateKey({ messageMissingKey: 'required' }),
  samples: Schema.optionalKey(QualitySamples),
  concurrency: Schema.optionalKey(IntBetween('Concurrency', 1, MAX_CONCURRENCY)),
  sampling: Schema.optionalKey(QualitySampling),
})
  .annotate({
    // On the struct: annotations given once a check is there would go to the check.
    description:
      'Starts a quality benchmark run: the benchmark, how many questions (one of the sizes it offers), and optional samples, concurrency and sampling.',
    message: 'Expected object',
    messageUnexpectedKey: 'unknown key',
  })
  .check(
    Schema.makeFilter(
      (request) => {
        const issue = sizeIssue(request);
        return issue === null ? undefined : { path: ['size'], issue };
      },
      // The OpenAPI document names the schema by the identifier of its last check.
      { identifier: 'QualityRunRequest' },
    ),
  );
export type QualityRunRequest = typeof QualityRunRequest.Type;

/** The server a run measured, as it was when the run started. */
export const QualityServer = Schema.Struct({
  profileId: Schema.NullOr(Schema.Int),
  profileName: Schema.NullOr(Schema.String),
  command: Schema.NullOr(Schema.String),
  modelPath: Schema.NullOr(Schema.String),
  /** A snapshot of `/props` (`default_generation_settings`, `total_slots`, `n_ctx`, `build_info`). */
  props: Schema.Record(Schema.String, Schema.Unknown),
}).annotate({
  identifier: 'QualityServer',
  description: 'The llama-server a quality run measured: profile, command line, model and a snapshot of its props.',
});
export type QualityServer = typeof QualityServer.Type;

export const QualityCounts = Schema.Struct({
  total: Schema.Int,
  done: Schema.Int,
  correct: Schema.Int,
  wrong: Schema.Int,
  unparsed: Schema.Int,
  truncated: Schema.Int,
  error: Schema.Int,
}).annotate({
  identifier: 'QualityCounts',
  description: 'Items of a run by outcome; `unparsed` and `truncated` are also counted in `wrong`.',
});
export type QualityCounts = typeof QualityCounts.Type;

/** A quality benchmark run. */
export const QualityRun = Schema.Struct({
  id: Schema.Int,
  benchmark: QualityBenchmark,
  size: Schema.Int,
  samples: Schema.Int,
  concurrency: Schema.Int,
  sampling: QualitySamplingStored,
  status: QualityRunStatus,
  error: Schema.NullOr(Schema.Struct({ tag: Schema.String, message: Schema.String })),
  server: QualityServer,
  /** The dataset revision, or the hash of its normalised content. */
  datasetVersion: Schema.String,
  promptVersion: Schema.Int,
  counts: QualityCounts,
  /** The mean of the question scores, in [0, 1]; null until an item is scored. */
  score: Schema.NullOr(Schema.Finite),
  low: Schema.NullOr(Schema.Finite),
  high: Schema.NullOr(Schema.Finite),
  tokens: Schema.Int,
  createdAt: Schema.Int,
  startedAt: Schema.NullOr(Schema.Int),
  finishedAt: Schema.NullOr(Schema.Int),
  /** The time the run spent stopped before its resumes, in ms: out of its duration. */
  pausedMs: Schema.Int,
}).annotate({
  identifier: 'QualityRun',
  description: 'A persisted quality benchmark run with its settings, server, counts and score.',
});
export type QualityRun = typeof QualityRun.Type;

/** One sample of one question. */
export const QualityItem = Schema.Struct({
  questionId: Schema.String,
  sample: Schema.Int,
  status: QualityItemStatus,
  extracted: Schema.NullOr(Schema.String),
  expected: Schema.String,
  tokens: Schema.NullOr(Schema.Int),
  durationMs: Schema.Int,
  content: Schema.String,
}).annotate({
  identifier: 'QualityItem',
  description: 'The outcome of one sample of one question: the answer extracted, the one expected and the reply.',
});
export type QualityItem = typeof QualityItem.Type;

/** An item without its reply, with its question's subject: what the list of a run's questions reads. */
export const QualityOutcome = Schema.Struct({
  questionId: Schema.String,
  sample: Schema.Int,
  status: QualityItemStatus,
  extracted: Schema.NullOr(Schema.String),
  expected: Schema.String,
  tokens: Schema.NullOr(Schema.Int),
  durationMs: Schema.Int,
  /** The question's subject in its dataset; null without one, or when the run's dataset version is not on the disk. */
  category: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'QualityOutcome',
  description:
    'The outcome of one sample of one question, without the reply: the answer extracted, the one expected, its tokens, its duration and the subject of its question.',
});
export type QualityOutcome = typeof QualityOutcome.Type;

/** A question as the model was asked it. */
export const QualityQuestion = Schema.Struct({
  text: Schema.String,
  /** The choices in the order of the prompt (GPQA's shuffled per question), `letters[i]` naming `choices[i]`. */
  choices: Schema.Array(Schema.String),
  letters: Schema.String,
  /** The letter of the right choice. */
  expected: Schema.String,
  category: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'QualityQuestion',
  description:
    'A question of a quality run as it was asked: its text, its choices in the order of the prompt and the right letter.',
});
export type QualityQuestion = typeof QualityQuestion.Type;

/** One question of a run: the question (null when the run's dataset version is not on the disk) and its samples. */
export const QualityQuestionView = Schema.Struct({
  question: Schema.NullOr(QualityQuestion),
  samples: Schema.Array(QualityItem),
}).annotate({
  identifier: 'QualityQuestionView',
  description:
    'One question of a quality run with each of its samples and their replies; `question` is null when the dataset version the run was asked from is not on the disk.',
});
export type QualityQuestionView = typeof QualityQuestionView.Type;

/** The live state of the current run. */
export const QualityLive = Schema.Struct({
  runId: Schema.Int,
  /** The items with a stored result, errors included: the run's `counts.done` (an `error` item retried counts once). */
  done: Schema.Int,
  total: Schema.Int,
  correct: Schema.Int,
  /** Counted as the run's `counts`: `unparsed` and `truncated` are wrong answers counted apart, `error` out of the score. */
  unparsed: Schema.Int,
  truncated: Schema.Int,
  error: Schema.Int,
  /** The running score and its 95 % interval, as the run's; null until an item is scored. */
  score: Schema.NullOr(Schema.Finite),
  low: Schema.NullOr(Schema.Finite),
  high: Schema.NullOr(Schema.Finite),
  etaMs: Schema.NullOr(Schema.Int),
}).annotate({
  identifier: 'QualityLive',
  description:
    'Progress of the quality run in progress (`done`: the items with a stored result, errors included, as the run’s `counts.done`), its outcomes so far, its running score with its 95 % interval, and the time it should still take.',
});
export type QualityLive = typeof QualityLive.Type;

/** Two runs of one benchmark compared on their common questions. */
export const QualityComparison = Schema.Struct({
  a: Schema.Int,
  b: Schema.Int,
  common: Schema.Int,
  diff: Schema.NullOr(Schema.Finite),
  low: Schema.NullOr(Schema.Finite),
  high: Schema.NullOr(Schema.Finite),
  /** The interval of the difference excludes 0, on enough common questions (`MIN_COMMON_QUESTIONS`). */
  significant: Schema.Boolean,
  /** The two runs did not sample with the same settings. */
  samplingDiffers: Schema.Boolean,
  /** The two runs were asked from different versions of their dataset (`datasetVersion`). */
  datasetDiffers: Schema.Boolean,
}).annotate({
  identifier: 'QualityComparison',
  description:
    'The paired difference between two runs (b − a) over their common questions, with its 95 % interval; whether their sampling settings (`samplingDiffers`) or their dataset versions (`datasetDiffers`) differ.',
});
export type QualityComparison = typeof QualityComparison.Type;

/** Where the dataset of a benchmark is: on the disk, to download, or to download with a token there is not. */
export const QualityDatasetState = Schema.Literals(['cached', 'download', 'token-required']).annotate({
  identifier: 'QualityDatasetState',
  description:
    'Where the dataset of a benchmark is: `cached` on the disk, `download` on the first run, `token-required` (gated, and no Hugging Face token found).',
});
export type QualityDatasetState = typeof QualityDatasetState.Type;

/**
 * The `max_tokens` of every request: the run's setting, else the benchmark's default capped by the slot's context when
 * it is known (a reply that loops ends `truncated`).
 */
export const maxTokensOf = (options: {
  readonly benchmark: QualityBenchmark;
  readonly sampling: QualitySamplingStored;
  readonly slotContext: number | null;
}): number => {
  if (options.sampling.maxTokens !== undefined) return options.sampling.maxTokens;
  const benchmarkDefault = QUALITY_CATALOGUE[options.benchmark].maxTokens;
  return options.slotContext === null ? benchmarkDefault : Math.min(benchmarkDefault, options.slotContext);
};

/**
 * The time a run has spent stopped once it is resumed at `now`: the gap since its end added. A run left running by a
 * process that was killed has no end, so its stop is not known: nothing is added. Nor for one stopped while it was being
 * prepared: its duration is counted from a start that comes after.
 */
export const pausedAfter: {
  (now: number): (run: Pick<QualityRun, 'startedAt' | 'pausedMs' | 'finishedAt'>) => number;
  (run: Pick<QualityRun, 'startedAt' | 'pausedMs' | 'finishedAt'>, now: number): number;
} = dual(2, (run: Pick<QualityRun, 'startedAt' | 'pausedMs' | 'finishedAt'>, now: number): number =>
  run.startedAt === null || run.finishedAt === null ? run.pausedMs : run.pausedMs + Math.max(0, now - run.finishedAt),
);

/** How long a run has run: from its start to its end (`now` while it goes on), the time it spent stopped left out. */
export const runDuration: {
  (now: number): (run: Pick<QualityRun, 'startedAt' | 'finishedAt' | 'pausedMs'>) => number | null;
  (run: Pick<QualityRun, 'startedAt' | 'finishedAt' | 'pausedMs'>, now: number): number | null;
} = dual(2, (run: Pick<QualityRun, 'startedAt' | 'finishedAt' | 'pausedMs'>, now: number): number | null =>
  run.startedAt === null ? null : Math.max(0, (run.finishedAt ?? now) - run.startedAt - run.pausedMs),
);

/** A benchmark of the catalogue as the form offers it, with the state of its dataset. */
export const QualityBenchmarkEntry = Schema.Struct({
  id: QualityBenchmark,
  label: Schema.String,
  sizes: Schema.Array(Schema.Int),
  defaultSize: Schema.Int,
  gated: Schema.Boolean,
  dataset: QualityDatasetState,
}).annotate({
  identifier: 'QualityBenchmarkEntry',
  description:
    'A quality benchmark: its label, the sizes a run may take, whether its dataset is gated and where it is.',
});
export type QualityBenchmarkEntry = typeof QualityBenchmarkEntry.Type;

/** How long a run should take before it starts. */
export const QualityEstimate = Schema.Struct({
  /** Questions × samples. */
  requests: Schema.Int,
  /** The mean tokens of an answer: an earlier run's on this model, else the benchmark's default. */
  tokensPerAnswer: Schema.Finite,
  /** An earlier run's throughput, else the model's last speed benchmark `tg` × the server's slots; null when unknown. */
  tokensPerSecond: Schema.NullOr(Schema.Finite),
  /** The duration it gives, null without a throughput. */
  seconds: Schema.NullOr(Schema.Int),
}).annotate({
  identifier: 'QualityEstimate',
  description:
    'The estimated duration of a quality run: the requests, the tokens per answer and the throughput it assumes.',
});
export type QualityEstimate = typeof QualityEstimate.Type;
