import type { QualityComparison } from '@llama-webui/shared';
import { num, plural } from '@/lib/format';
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
  if (c.diff === null || c.low === null || c.high === null) return 'The two runs have no scored question in common.';
  const interval = `The 95% interval (${signed(c.low)} to ${signed(c.high)} pts)`;
  if (!c.significant) return `No significant difference. ${interval} includes 0.`;
  const points = num(1).format(Math.abs(c.diff) * 100);
  return `B scores ${points} pts ${c.diff > 0 ? 'higher' : 'lower'}. ${interval} excludes 0.`;
}

/** How many common questions the two runs scored differently, and which way. */
export function differLine(counts: Record<CompareFilter, number>): string {
  if (counts.differ === 0) return 'The two runs agree on every common question.';
  return `${counts.differ} ${plural(counts.differ, 'question differs', 'questions differ')}: A better on ${counts['a-better']}, B better on ${counts['b-better']}.`;
}

/** The axis of the verdict: centred on 0, wide enough for the interval, never narrower than ±5 points. */
export function verdictAxis(c: Pick<QualityComparison, 'low' | 'high'>): { min: number; max: number } {
  const reach = Math.max(Math.abs(bounded(c.low ?? 0)), Math.abs(bounded(c.high ?? 0)), 0.05);
  return { min: -reach, max: reach };
}
