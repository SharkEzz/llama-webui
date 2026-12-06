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
  ...more,
});

const base = { requests: 200, previous: [], benchTg: null, concurrency: 1, defaultTokens: 1500 };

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

  it('the newest done run gives the tokens per answer and the throughput', () => {
    const previous = [
      run({ id: 1, createdAt: 1_000, tokens: 1_000 }),
      // The newest done run: 3,000 tokens for 10 answers in 10 s.
      run({ id: 2, createdAt: 2_000, tokens: 3_000, startedAt: 2_000, finishedAt: 12_000 }),
      // Newer, but not done, or with nothing done: not read.
      run({ id: 3, createdAt: 3_000, status: 'failed', tokens: 99_000 }),
      run({ id: 4, createdAt: 4_000, status: 'interrupted', tokens: 99_000 }),
      run({
        id: 5,
        createdAt: 5_000,
        tokens: 0,
        counts: { total: 10, done: 0, correct: 0, wrong: 0, unparsed: 0, truncated: 0, error: 0 },
      }),
    ];
    expect(estimateOf({ ...base, requests: 100, previous, benchTg: 40, concurrency: 2 })).toEqual({
      requests: 100,
      tokensPerAnswer: 300,
      tokensPerSecond: 300,
      seconds: 100,
    });
  });

  it("a done run without its times gives the tokens per answer; the throughput is the speed benchmark's", () => {
    const previous = [run({ tokens: 2_000, startedAt: null, finishedAt: null })];
    expect(estimateOf({ ...base, previous, benchTg: 25, concurrency: 4 })).toEqual({
      requests: 200,
      tokensPerAnswer: 200,
      tokensPerSecond: 100,
      seconds: 400,
    });
  });

  it('a done run that took no time gives no throughput; nothing else known: no duration', () => {
    const previous = [run({ tokens: 2_000, startedAt: 5_000, finishedAt: 5_000 })];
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
