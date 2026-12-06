import { num } from '@/lib/format';

/** A score in [0, 1] as a percentage with one decimal (“74.0%”), “—” when there is none yet. */
export const formatScore = (score: number | null): string => (score === null ? '—' : `${num(1).format(score * 100)}%`);

/** Half the width of a 95 % interval, in points (“±3.8”); empty without an interval. */
export const formatHalfWidth = (low: number | null, high: number | null): string =>
  low === null || high === null ? '' : `±${num(1).format(((high - low) / 2) * 100)}`;

/** A difference of two scores in signed points: “+5.2 pts”, “−7.1 pts”, “0.0 pts”. */
export function formatPoints(diff: number): string {
  const points = num(1).format(Math.abs(diff) * 100);
  const sign = points === '0.0' ? '' : diff > 0 ? '+' : '−';
  return `${sign}${points} pts`;
}

/** The outcomes of a run, each counted once: they add up to the items done. */
export interface OutcomeTally {
  readonly correct: number;
  /** A letter that is not the right one; an unparsed or truncated answer is counted in its own field. */
  readonly wrong: number;
  readonly unparsed: number;
  readonly truncated: number;
  readonly error: number;
}

/** A run's counts or a live progress as disjoint outcomes (the server counts unparsed and truncated in `wrong`). */
export const outcomeTally = (c: {
  readonly done: number;
  readonly correct: number;
  readonly unparsed: number;
  readonly truncated: number;
  readonly error: number;
}): OutcomeTally => ({
  correct: c.correct,
  wrong: c.done - c.correct - c.unparsed - c.truncated - c.error,
  unparsed: c.unparsed,
  truncated: c.truncated,
  error: c.error,
});
