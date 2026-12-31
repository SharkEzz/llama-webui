import type { QualityItem, QualityItemStatus } from './quality.ts';

/** The 0.975 quantile of Student's t for 1 to 30 degrees of freedom (a two-sided 95 % interval). */
const T_975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
  2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];
const Z_975 = 1.96;

/** The two-sided 95 % quantile for `df` degrees of freedom (the normal's beyond the table). */
const tQuantile = (df: number): number => T_975[df - 1] ?? Z_975;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** What the statistics read of an item: its question and its outcome. */
export type ScoredItem = Pick<QualityItem, 'questionId' | 'status'>;

/** An item as the statistics keep it: a whole item (its reply among the rest) narrowed to its question and outcome. */
export const scoredOf = (item: ScoredItem): ScoredItem => ({ questionId: item.questionId, status: item.status });

/** What an item counts for: 1 when correct, 0 when wrong, unparsed or truncated, nothing when the request failed. */
export const itemScore = (status: QualityItemStatus): 0 | 1 | null =>
  status === 'error' ? null : status === 'correct' ? 1 : 0;

/** The score of each question: the mean of its scored samples. A question with none is absent. */
export const questionScores = (items: ReadonlyArray<ScoredItem>): ReadonlyMap<string, number> => {
  const sums = new Map<string, { sum: number; n: number }>();
  for (const item of items) {
    const score = itemScore(item.status);
    if (score === null) continue;
    const acc = sums.get(item.questionId) ?? { sum: 0, n: 0 };
    acc.sum += score;
    acc.n += 1;
    sums.set(item.questionId, acc);
  }
  return new Map(Array.from(sums, ([id, { sum, n }]) => [id, sum / n]));
};

/** The Wilson score interval (z = 1.96) of `correct` out of `n`. */
export const wilson = (correct: number, n: number): { low: number; high: number } => {
  if (n <= 0) return { low: 0, high: 1 };
  const p = correct / n;
  const z2 = Z_975 * Z_975;
  const denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const half = (Z_975 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  // Exact at the edges: the formula leaves rounding noise (2.8e-17, 0.9999999999999999) where the bound is 0 or 1.
  return { low: correct <= 0 ? 0 : clamp01(centre - half), high: correct >= n ? 1 : clamp01(centre + half) };
};

/**
 * The mean of `values`, each from `min` to 1, with its t interval (sample standard deviation, n − 1); null with fewer
 * than two values. Equal values have no deviation, which says nothing of the questions not asked: the share of all
 * questions with that value is then at least Wilson's lower bound, and the others can have any value.
 */
const meanInterval = (
  values: ReadonlyArray<number>,
  min: -1 | 0,
): { mean: number; low: number; high: number } | null => {
  const n = values.length;
  if (n < 2) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / n;
  if (values.every((v) => v === values[0])) {
    const { low: share } = wilson(n, n);
    return { mean, low: mean * share + min * (1 - share), high: mean * share + (1 - share) };
  }
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1);
  const half = (tQuantile(n - 1) * Math.sqrt(variance)) / Math.sqrt(n);
  return { mean, low: mean - half, high: mean + half };
};

/**
 * The score of a run and its 95 % interval, from its items: one sample per question → Wilson on the proportion of
 * correct answers; several → a t interval over the question scores, clamped to [0, 1]. Null when there is nothing to
 * say (no scored question, or a single one with several samples).
 */
export const runInterval = (
  items: ReadonlyArray<ScoredItem>,
  samples: number,
): { score: number; low: number; high: number } | null => {
  const scores = Array.from(questionScores(items).values());
  if (scores.length === 0) return null;
  if (samples <= 1) {
    const correct = scores.reduce((sum, s) => sum + s, 0);
    return { score: correct / scores.length, ...wilson(correct, scores.length) };
  }
  const r = meanInterval(scores, 0);
  return r === null ? null : { score: r.mean, low: clamp01(r.low), high: clamp01(r.high) };
};

/** The fewest common questions from which a difference can be told from noise. */
export const MIN_COMMON_QUESTIONS = 10;

/**
 * `b` against `a` on the questions both scored: the mean of `b − a` with its t interval; `significant` when the
 * interval excludes 0 on `MIN_COMMON_QUESTIONS` questions or more. Fewer than two common questions give nulls.
 */
export const compareRuns = (
  a: ReadonlyArray<ScoredItem>,
  b: ReadonlyArray<ScoredItem>,
): { common: number; diff: number | null; low: number | null; high: number | null; significant: boolean } => {
  const scoresA = questionScores(a);
  const differences: Array<number> = [];
  for (const [id, scoreB] of questionScores(b)) {
    const scoreA = scoresA.get(id);
    if (scoreA !== undefined) differences.push(scoreB - scoreA);
  }
  const r = meanInterval(differences, -1);
  if (r === null) return { common: differences.length, diff: null, low: null, high: null, significant: false };
  return {
    common: differences.length,
    diff: r.mean,
    low: r.low,
    high: r.high,
    significant: differences.length >= MIN_COMMON_QUESTIONS && (r.low > 0 || r.high < 0),
  };
};
