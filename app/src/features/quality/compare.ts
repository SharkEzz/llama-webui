import { MIN_COMMON_QUESTIONS, type QualityComparison } from '@llama-webui/shared';
import { formatInt, num, plural } from '@/lib/format';
import type { CompareFilter } from './rows';

/** A difference of two scores lies within ±1: a normal interval over few questions can reach past it. */
export const bounded = (diff: number) => Math.min(1, Math.max(-1, diff));

/** A difference in points with its sign, without the unit: “+0.3”, “−7.1”, “0.0”. */
const signed = (diff: number) => {
  const points = num(1).format(Math.abs(bounded(diff)) * 100);
  return points === '0.0' ? points : `${diff > 0 ? '+' : '−'}${points}`;
};

/** The verdict of a comparison in words: which way B goes and whether the interval of the difference excludes 0. */
export function verdictText(c: QualityComparison): string {
  if (c.diff === null || c.low === null || c.high === null) {
    return c.common === 1
      ? 'The two runs have only one scored question in common: too few to compare.'
      : 'The two runs have no scored question in common.';
  }
  const interval = `The 95% interval (${signed(c.low)} to ${signed(c.high)} pts)`;
  if (c.common < MIN_COMMON_QUESTIONS)
    return `Only ${c.common} scored questions in common: at least ${MIN_COMMON_QUESTIONS} are needed to tell a difference from noise.`;
  if (!c.significant) return `No significant difference. ${interval} includes 0.`;
  const points = num(1).format(Math.abs(c.diff) * 100);
  return `B scores ${points} pts ${c.diff > 0 ? 'higher' : 'lower'}. ${interval} excludes 0.`;
}

/** How many common questions the two runs scored differently, and which way. */
export function differLine(counts: Record<CompareFilter, number>): string {
  if (counts.differ === 0) return 'The two runs agree on every common question.';
  return `${formatInt(counts.differ)} ${plural(counts.differ, 'question differs', 'questions differ')}: A better on ${formatInt(counts['a-better'])}, B better on ${formatInt(counts['b-better'])}.`;
}

/** The axis of the verdict: centred on 0, wide enough for the interval, never narrower than ±5 points. */
export function verdictAxis(c: Pick<QualityComparison, 'low' | 'high'>): { min: number; max: number } {
  const reach = Math.max(Math.abs(bounded(c.low ?? 0)), Math.abs(bounded(c.high ?? 0)), 0.05);
  return { min: -reach, max: reach };
}

/** What a side of the comparison page reads of a run: its status and its outcomes once they are read. */
export interface ComparedSide {
  readonly status: string | undefined;
  readonly outcomes: ReadonlyArray<{ readonly status: string }> | null;
}

/** How many outcomes of each status, as a key (`correct=3,error=1`): a resume can change them without adding any. */
function tally(outcomes: ReadonlyArray<{ readonly status: string }>): string {
  const counts = new Map<string, number>();
  for (const { status } of outcomes) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts]
    .map(([status, n]) => `${status}=${n}`)
    .toSorted()
    .join(',');
}

/**
 * When the comparison is asked again: once both runs' outcomes are read, then as their statuses change when they are read
 * again (a running run's every 10 s at most) or a run's status changes; never on each live progress. Null until both are read.
 */
export function comparisonVersion(a: ComparedSide, b: ComparedSide): string | null {
  if (a.status === undefined || b.status === undefined || a.outcomes === null || b.outcomes === null) return null;
  return `${a.status}:${tally(a.outcomes)}/${b.status}:${tally(b.outcomes)}`;
}
