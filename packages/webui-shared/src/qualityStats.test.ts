import { expect, test } from 'vitest';
import type { QualityItem } from './quality.ts';
import { compareRuns, itemScore, questionScores, runInterval, scoredOf, wilson } from './qualityStats.ts';

const item = (questionId: string, status: QualityItem['status'], sample = 0): QualityItem => ({
  questionId,
  sample,
  status,
  extracted: null,
  expected: 'A',
  tokens: null,
  durationMs: 0,
  content: '',
});

/** Items of one sample per question, `correct` for a 1 and `wrong` for a 0. */
const answers = (scores: ReadonlyArray<0 | 1>, prefix = 'q'): ReadonlyArray<QualityItem> =>
  scores.map((s, i) => item(`${prefix}${i}`, s === 1 ? 'correct' : 'wrong'));

test('itemScore: correct is 1, wrong, unparsed and truncated are 0, an error is not scored', () => {
  expect(itemScore('correct')).toBe(1);
  expect(itemScore('wrong')).toBe(0);
  expect(itemScore('unparsed')).toBe(0);
  expect(itemScore('truncated')).toBe(0);
  expect(itemScore('error')).toBeNull();
});

test('wilson(50, 100) is the interval of a half', () => {
  const { low, high } = wilson(50, 100);
  expect(low).toBeCloseTo(0.4038, 4);
  expect(high).toBeCloseTo(0.5962, 4);
});

test('wilson(0, 10) starts at 0 and stays above it at the top', () => {
  const { low, high } = wilson(0, 10);
  expect(low).toBe(0);
  expect(high).toBeCloseTo(0.2775, 4);
});

test('wilson ends exactly at 0 for no correct answer and at 1 for all of them', () => {
  for (let n = 1; n <= 50; n++) {
    expect(wilson(0, n).low).toBe(0);
    expect(wilson(n, n).high).toBe(1);
  }
});

test('wilson of no answer at all is the whole range, not NaN', () => {
  expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
});

test('questionScores averages the samples of a question and skips the errors', () => {
  const scores = questionScores([
    item('a', 'correct', 0),
    item('a', 'wrong', 1),
    item('b', 'correct', 0),
    item('b', 'error', 1),
    item('c', 'error', 0),
    item('c', 'error', 1),
  ]);
  expect(Object.fromEntries(scores)).toEqual({ a: 0.5, b: 1 });
});

test('runInterval with one sample is the Wilson interval of the correct answers', () => {
  const r = runInterval(answers([1, 0, 1, 0]), 1);
  const w = wilson(2, 4);
  expect(r).toEqual({ score: 0.5, low: w.low, high: w.high });
});

test('runInterval counts what an error left unanswered out of the proportion', () => {
  const r = runInterval([...answers([1, 1]), item('e', 'error')], 1);
  expect(r?.score).toBe(1);
  expect(r?.high).toBe(1);
});

test('runInterval with several samples is a t interval over the question scores', () => {
  // Two samples of five questions scoring 1, 0.5, 0, 1, 1: mean 0.7, s² = 0.8 / 4 = 0.2 over n = 5 → df 4, t = 2.776.
  const items = [
    item('q0', 'correct', 0),
    item('q0', 'correct', 1),
    item('q1', 'correct', 0),
    item('q1', 'wrong', 1),
    item('q2', 'wrong', 0),
    item('q2', 'truncated', 1),
    item('q3', 'correct', 0),
    item('q3', 'correct', 1),
    item('q4', 'correct', 0),
    item('q4', 'correct', 1),
  ];
  const half = (2.776 * Math.sqrt((0.09 + 0.04 + 0.49 + 0.09 + 0.09) / 4)) / Math.sqrt(5);
  const r = runInterval(items, 2);
  expect(r?.score).toBeCloseTo(0.7, 10);
  expect(r?.low).toBeCloseTo(0.7 - half, 10);
  // The upper end (1.2552) is clamped to 1.
  expect(r?.high).toBe(1);
});

test('runInterval clamps the t interval to [0, 1]', () => {
  const items = answers([1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);
  const r = runInterval(items, 2);
  expect(r?.high).toBe(1);
  expect(r?.low).toBeGreaterThanOrEqual(0);
});

test('runInterval of a single question with several samples has no interval to give', () => {
  expect(runInterval([item('a', 'correct', 0), item('a', 'wrong', 1)], 2)).toBeNull();
});

test('runInterval of nothing scored is null', () => {
  expect(runInterval([], 1)).toBeNull();
  expect(runInterval([item('a', 'error')], 1)).toBeNull();
});

test('compareRuns: half of ten common questions gained is a significant difference', () => {
  const a = answers([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const b = answers([1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
  const r = compareRuns(a, b);
  expect(r.common).toBe(10);
  expect(r.diff).toBeCloseTo(0.5, 10);
  // s = sqrt(0.25 * 10 / 9), t (df 9) = 2.262
  const half = (2.262 * Math.sqrt((0.25 * 10) / 9)) / Math.sqrt(10);
  expect(r.low).toBeCloseTo(0.5 - half, 10);
  expect(r.high).toBeCloseTo(0.5 + half, 10);
  expect(r.low).toBeCloseTo(0.123, 3);
  expect(r.high).toBeCloseTo(0.877, 3);
  expect(r.significant).toBe(true);
});

test('compareRuns: identical runs differ by nothing, within what so few questions can tell', () => {
  const a = answers([1, 0, 1, 1, 0]);
  const r = compareRuns(a, a);
  expect(r).toMatchObject({ common: 5, diff: 0, significant: false });
  // The five questions stand for Wilson's lower bound of all; the others can go either way.
  const others = 1 - wilson(5, 5).low;
  expect(others).toBeGreaterThan(0.4);
  expect(r.low).toBeCloseTo(-others, 10);
  expect(r.high).toBeCloseTo(others, 10);
});

test('compareRuns: equal differences keep an interval, and a few questions are never significant', () => {
  const gained = (n: number) =>
    compareRuns(answers(Array.from({ length: n }, () => 0)), answers(Array.from({ length: n }, () => 1)));
  const two = gained(2);
  expect(two.low).toBeLessThan(0);
  expect(two.high).toBe(1);
  expect(two.significant).toBe(false);
  // Its interval excludes 0, on too few questions.
  expect(gained(9).low).toBeGreaterThan(0);
  expect(gained(9).significant).toBe(false);
  expect(gained(10).significant).toBe(true);
});

test('runInterval with several samples: equal scores keep the interval of one sample', () => {
  const items = [item('a', 'correct', 0), item('a', 'correct', 1), item('b', 'correct', 0), item('b', 'correct', 1)];
  const r = runInterval(items, 2);
  expect(r?.score).toBe(1);
  expect(r?.low).toBeCloseTo(wilson(2, 2).low, 10);
  expect(r?.high).toBe(1);
});

test('compareRuns: disjoint runs have no common question', () => {
  expect(compareRuns(answers([1, 0], 'x'), answers([1, 0], 'y'))).toEqual({
    common: 0,
    diff: null,
    low: null,
    high: null,
    significant: false,
  });
});

test('compareRuns: one common question is too few', () => {
  expect(compareRuns(answers([1]), answers([0]))).toEqual({
    common: 1,
    diff: null,
    low: null,
    high: null,
    significant: false,
  });
});

test('compareRuns: a question an error left unscored is not common', () => {
  const a = [...answers([0, 0, 0]), item('q3', 'error')];
  const b = answers([1, 1, 1, 1]);
  expect(compareRuns(a, b).common).toBe(3);
});

test('compareRuns beyond 30 degrees of freedom uses 1.96', () => {
  const a = answers(Array.from({ length: 40 }, () => 0));
  const b = answers(Array.from({ length: 40 }, (_, i) => (i < 20 ? 1 : 0)));
  const r = compareRuns(a, b);
  const half = (1.96 * Math.sqrt((0.25 * 40) / 39)) / Math.sqrt(40);
  expect(r.high).toBeCloseTo(0.5 + half, 10);
});

test("scoredOf keeps an item's question and outcome, not its reply: a run holds every outcome till it ends", () => {
  const long = { ...item('q1', 'correct', 2), content: 'x'.repeat(8192) };
  expect(scoredOf(long)).toEqual({ questionId: 'q1', status: 'correct' });
});
