import type { QualityBenchmark, QualityEstimate, QualityRun } from '@llama-webui/shared';

/** The tokens of an answer when no earlier run says: a multiple-choice answer with its reasoning. */
export const DEFAULT_TOKENS: Record<QualityBenchmark, number> = {
  'gpqa-diamond': 1500,
  'mmlu-pro': 1500,
};

/** What an estimate reads. */
export interface EstimateInput {
  /** Questions × samples. */
  readonly requests: number;
  /**
   * The newest `done` run of the benchmark on the model of the server that serves (`QualityRunsRepo.latestDone`), with
   * its active time: the sum of the durations of its answered items, in ms.
   */
  readonly previous: { readonly run: QualityRun; readonly activeMs: number } | null;
  /** The `tg` (tokens/s) of the newest successful speed benchmark of that model, if any. */
  readonly benchTg: number | null;
  /** The slots of the server (`total_slots`), 1 when unknown: the requests answered at once. */
  readonly concurrency: number;
  readonly defaultTokens: number;
}

/**
 * The tokens per second of a run while it asked: its tokens over its active time shared by the requests it sent at once
 * (`concurrency`). Not its wall time: a resumed run keeps its first `startedAt`, and its pause would count.
 */
const throughputOf = (run: QualityRun, activeMs: number): number | null =>
  activeMs > 0 ? run.tokens / (activeMs / run.concurrency / 1000) : null;

/**
 * How long a run should take. The earlier run, when it answered something, gives the tokens per answer (its tokens
 * over its answered items, `error` ones out) and the throughput (`throughputOf`); else the default tokens, and the
 * speed benchmark's `tg` times the server's slots. No throughput: no duration.
 */
export const estimateOf = (input: EstimateInput): QualityEstimate => {
  const { previous } = input;
  const answered = previous === null ? 0 : previous.run.counts.done - previous.run.counts.error;
  const read = previous !== null && answered > 0 && previous.run.tokens > 0 ? previous : null;
  const tokensPerAnswer = read === null ? input.defaultTokens : read.run.tokens / answered;
  const fromBench = input.benchTg !== null && input.benchTg > 0 ? input.benchTg * input.concurrency : null;
  const tokensPerSecond = (read === null ? null : throughputOf(read.run, read.activeMs)) ?? fromBench;
  return {
    requests: input.requests,
    tokensPerAnswer,
    tokensPerSecond,
    seconds: tokensPerSecond === null ? null : Math.round((input.requests * tokensPerAnswer) / tokensPerSecond),
  };
};
