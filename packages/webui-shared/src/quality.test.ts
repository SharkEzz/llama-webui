import { Result, Schema } from 'effect';
import { expect, test } from 'vitest';
import { issuesOf } from './api/errors.ts';
import { STRICT } from './profile.ts';
import { QUALITY_CATALOGUE, QualityRun, QualityRunRequest, pausedAfter, runDuration } from './quality.ts';

const decode = Schema.decodeUnknownResult(QualityRunRequest, STRICT);

/** The issues of a request that must not decode. */
const issues = (input: unknown) => {
  const result = decode(input);
  if (Result.isSuccess(result)) throw new Error('expected the request to be refused');
  return issuesOf(result.failure.issue);
};

test('a request with only a benchmark and a size decodes', () => {
  expect(Result.isSuccess(decode({ benchmark: 'mmlu-pro', size: 200 }))).toBe(true);
});

test('a complete request decodes', () => {
  const input = {
    benchmark: 'gpqa-diamond',
    size: 100,
    samples: 4,
    concurrency: 8,
    sampling: { maxTokens: 4096, temperature: 0.6, seed: 7 },
  };
  expect(Result.getOrThrow(decode(input))).toEqual(input);
});

test('a request refuses an unknown key', () => {
  expect(issues({ benchmark: 'mmlu-pro', size: 200, extra: 1 })).toEqual([{ path: ['extra'], message: 'unknown key' }]);
  expect(issues({ benchmark: 'mmlu-pro', size: 200, sampling: { top_p: 1 } })).toEqual([
    { path: ['sampling', 'top_p'], message: 'unknown key' },
  ]);
});

test('a request refuses a size of 0, 3 samples and a temperature of 3', () => {
  expect(issues({ benchmark: 'mmlu-pro', size: 0 }).map((i) => i.path)).toEqual([['size']]);
  expect(issues({ benchmark: 'mmlu-pro', size: 1.5 }).map((i) => i.path)).toEqual([['size']]);
  expect(issues({ benchmark: 'mmlu-pro', size: 200, samples: 3 }).map((i) => i.path)).toEqual([['samples']]);
  expect(issues({ benchmark: 'mmlu-pro', size: 200, sampling: { temperature: 3 } }).map((i) => i.path)).toEqual([
    ['sampling', 'temperature'],
  ]);
});

test('a request refuses a concurrency out of 1..64 and an unknown benchmark', () => {
  expect(issues({ benchmark: 'mmlu-pro', size: 200, concurrency: 0 }).map((i) => i.path)).toEqual([['concurrency']]);
  expect(issues({ benchmark: 'mmlu-pro', size: 200, concurrency: 65 }).map((i) => i.path)).toEqual([['concurrency']]);
  expect(issues({ benchmark: 'nope', size: 200 }).map((i) => i.path)).toEqual([['benchmark']]);
});

test('a run without a score encodes', () => {
  const run: QualityRun = {
    id: 1,
    benchmark: 'mmlu-pro',
    size: 200,
    samples: 1,
    concurrency: 4,
    sampling: {},
    status: 'preparing',
    error: null,
    server: { profileId: null, profileName: null, command: null, modelPath: null, props: {} },
    datasetVersion: 'abc',
    promptVersion: 1,
    counts: { total: 200, done: 0, correct: 0, wrong: 0, unparsed: 0, truncated: 0, error: 0 },
    score: null,
    low: null,
    high: null,
    tokens: 0,
    createdAt: 1,
    startedAt: null,
    finishedAt: null,
    pausedMs: 0,
  };
  expect(Result.getOrThrow(Schema.encodeResult(QualityRun)(run))).toEqual(run);
});

test('the catalogue offers the sizes of each benchmark, its default among them', () => {
  expect(QUALITY_CATALOGUE['gpqa-diamond'].sizes).toEqual([50, 100, 198]);
  expect(QUALITY_CATALOGUE['gpqa-diamond'].gated).toBe(true);
  expect(QUALITY_CATALOGUE['mmlu-pro'].sizes).toEqual([200, 500, 1000, 12032]);
  for (const entry of Object.values(QUALITY_CATALOGUE)) expect(entry.sizes).toContain(entry.defaultSize);
});

test("GPQA's choices are shuffled per question (its dataset lists the right one first), MMLU-Pro's are not", () => {
  expect(QUALITY_CATALOGUE['gpqa-diamond'].shuffleChoices).toBe(true);
  expect(QUALITY_CATALOGUE['mmlu-pro'].shuffleChoices).toBe(false);
});

test('a run lasts from its start to its end, without the time it spent stopped before a resume', () => {
  // Started at 1,000, stopped at 5,000, resumed at 65,000: 60 s stopped.
  const paused = pausedAfter({ startedAt: 1_000, pausedMs: 0, finishedAt: 5_000 }, 65_000);
  expect(paused).toBe(60_000);
  expect(pausedAfter({ startedAt: 1_000, pausedMs: paused, finishedAt: 70_000 }, 71_000)).toBe(61_000);
  // A run left running by a process that was killed has no end: its stop is not known, nothing is added.
  expect(pausedAfter({ startedAt: 1_000, pausedMs: 7, finishedAt: null }, 71_000)).toBe(7);
  // Stopped while it was being prepared: it had not started, its duration does not include the wait.
  expect(pausedAfter({ startedAt: null, pausedMs: 0, finishedAt: 5_000 }, 3_605_000)).toBe(0);
  expect(runDuration({ startedAt: 1_000, finishedAt: 90_000, pausedMs: 60_000 }, 100_000)).toBe(29_000);
  expect(runDuration({ startedAt: 1_000, finishedAt: null, pausedMs: 60_000 }, 100_000)).toBe(39_000);
  expect(runDuration({ startedAt: null, finishedAt: null, pausedMs: 0 }, 100_000)).toBeNull();
});
