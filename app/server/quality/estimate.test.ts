import type { QualityRun } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import { estimateOf } from './estimate.ts';

/** A run of MMLU-Pro on `/m.gguf`, done, with `more` over it. */
const run = (more: Partial<QualityRun>): QualityRun => ({
  id: 1,
  benchmark: 'mmlu-pro',
  size: 200,
  samples: 1,
  concurrency: 2,
  sampling: {},
  status: 'done',
  error: null,
  server: { profileId: null, profileName: null, command: null, modelPath: '/m.gguf', props: {} },
  datasetVersion: 'v1',
  promptVersion: 1,
  counts: { total: 10, done: 10, correct: 5, wrong: 5, unparsed: 0, truncated: 0, error: 0 },
  score: 0.5,
  low: 0.2,
  high: 0.8,
  tokens: 1000,
  createdAt: 1_000,
  startedAt: 1_000,
  finishedAt: 11_000,
  pausedMs: 0,
  ...more,
});

const base = { requests: 200, previous: null, benchTg: null, concurrency: 1, defaultTokens: 1500 };

describe('estimateOf', () => {
  it('without an earlier run nor a speed benchmark: the default tokens, no throughput, no duration', () => {
    expect(estimateOf(base)).toEqual({ requests: 200, tokensPerAnswer: 1500, tokensPerSecond: null, seconds: null });
  });

  it("without an earlier run: the speed benchmark's tg times the server's slots", () => {
    expect(estimateOf({ ...base, benchTg: 40, concurrency: 2 })).toEqual({
      requests: 200,
      tokensPerAnswer: 1500,
      tokensPerSecond: 80,
      seconds: 3750,
    });
  });

  it('the earlier run gives the tokens per answer and the throughput over its active time', () => {
    // 3,000 tokens for 10 answers, 20 s of requests two at a time: 10 s of activity, 300 tokens/s.
    const previous = { run: run({ tokens: 3_000 }), activeMs: 20_000 };
    expect(estimateOf({ ...base, requests: 100, previous, benchTg: 40, concurrency: 2 })).toEqual({
      requests: 100,
      tokensPerAnswer: 300,
      tokensPerSecond: 300,
      seconds: 100,
    });
  });

  it('a resumed run: its pause between the first start and the end does not count', () => {
    // Started an hour before it finished, but asked for 20 s only.
    const resumed = run({ tokens: 3_000, startedAt: 0, finishedAt: 3_600_000 });
    expect(estimateOf({ ...base, previous: { run: resumed, activeMs: 20_000 } })).toEqual({
      requests: 200,
      tokensPerAnswer: 300,
      tokensPerSecond: 300,
      seconds: 200,
    });
  });

  it('the tokens per answer leave the failed requests out', () => {
    const withErrors = run({
      tokens: 2_000,
      counts: { total: 10, done: 10, correct: 4, wrong: 4, unparsed: 0, truncated: 0, error: 2 },
    });
    expect(estimateOf({ ...base, previous: { run: withErrors, activeMs: 10_000 } }).tokensPerAnswer).toBe(250);
  });

  it('an earlier run with no answer or no tokens is not read', () => {
    const failedOnly = run({
      tokens: 0,
      counts: { total: 10, done: 3, correct: 0, wrong: 0, unparsed: 0, truncated: 0, error: 3 },
    });
    expect(estimateOf({ ...base, previous: { run: failedOnly, activeMs: 0 }, benchTg: 10 })).toEqual({
      requests: 200,
      tokensPerAnswer: 1500,
      tokensPerSecond: 10,
      seconds: 30_000,
    });
  });

  it("an earlier run without active time gives the tokens per answer; the throughput is the speed benchmark's", () => {
    const previous = { run: run({ tokens: 2_000 }), activeMs: 0 };
    expect(estimateOf({ ...base, previous, benchTg: 25, concurrency: 4 })).toEqual({
      requests: 200,
      tokensPerAnswer: 200,
      tokensPerSecond: 100,
      seconds: 400,
    });
    expect(estimateOf({ ...base, previous })).toEqual({
      requests: 200,
      tokensPerAnswer: 200,
      tokensPerSecond: null,
      seconds: null,
    });
  });

  it('the duration is rounded to whole seconds', () => {
    expect(estimateOf({ ...base, requests: 7, defaultTokens: 10, benchTg: 3 }).seconds).toBe(23);
  });
});
