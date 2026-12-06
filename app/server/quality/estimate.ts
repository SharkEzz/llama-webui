import type { QualityBenchmark, QualityEstimate, QualityRun } from '@llama-webui/shared';
import { Array as Arr, Option, Order } from 'effect';

/** The tokens of an answer when no earlier run says: a multiple-choice answer with its reasoning. */
export const DEFAULT_TOKENS: Record<QualityBenchmark, number> = {
  'gpqa-diamond': 1500,
  'mmlu-pro': 1500,
};

/** What an estimate reads. */
export interface EstimateInput {
  /** Questions × samples. */
  readonly requests: number;
  /** The runs of the benchmark on the model of the server that serves, in any order and any status. */
  readonly previous: ReadonlyArray<QualityRun>;
  /** The `tg` (tokens/s) of the newest successful speed benchmark of that model, if any. */
  readonly benchTg: number | null;
  /** The slots of the server (`total_slots`), 1 when unknown: the requests answered at once. */
  readonly concurrency: number;
  readonly defaultTokens: number;
}

const newestFirst = Order.flip(
  Order.combine(
    Order.mapInput(Order.Number, (run: QualityRun) => run.createdAt),
    Order.mapInput(Order.Number, (run: QualityRun) => run.id),
  ),
);

/** The tokens per second of a run: its tokens over its duration, when it has one. */
const throughputOf = (run: QualityRun): number | null =>
  run.startedAt !== null && run.finishedAt !== null && run.finishedAt > run.startedAt
    ? run.tokens / ((run.finishedAt - run.startedAt) / 1000)
    : null;

/**
 * How long a run should take. The newest `done` run of `previous` that answered something gives the tokens per answer
 * (its tokens over its finished items) and the throughput (its tokens over its duration); else the default tokens, and
 * the speed benchmark's `tg` times the server's slots. No throughput: no duration.
 */
export const estimateOf = (input: EstimateInput): QualityEstimate => {
  const last = Arr.head(
    Arr.sort(
      Arr.filter(input.previous, (run) => run.status === 'done' && run.counts.done > 0 && run.tokens > 0),
      newestFirst,
    ),
  );
  const tokensPerAnswer = Option.match(last, {
    onNone: () => input.defaultTokens,
    onSome: (run) => run.tokens / run.counts.done,
  });
  const fromBench = input.benchTg !== null && input.benchTg > 0 ? input.benchTg * input.concurrency : null;
  const tokensPerSecond = Option.flatMapNullishOr(last, throughputOf).pipe(Option.getOrElse(() => fromBench));
  return {
    requests: input.requests,
    tokensPerAnswer,
    tokensPerSecond,
    seconds: tokensPerSecond === null ? null : Math.round((input.requests * tokensPerAnswer) / tokensPerSecond),
  };
};
