import { cn } from '@/lib/utils';
import { formatPoints, formatScore } from './format';
import { axisPct } from './rows';

interface ScoreIntervalProps {
  readonly score: number | null;
  readonly low: number | null;
  readonly high: number | null;
  /** The axis, in the unit of the score: 0–1 for a score, a span around 0 for a difference. */
  readonly min?: number;
  readonly max?: number;
  /** A difference: the axis marks 0, and the label reads in points. */
  readonly zero?: boolean;
  readonly className?: string;
}

/**
 * A score and its 95 % interval drawn on an axis: the interval as a band, the score as a tick. Rows of a table drawn
 * on the same axis read as one chart, each run's band beside the others'.
 */
export function ScoreInterval({ score, low, high, min = 0, max = 1, zero = false, className }: ScoreIntervalProps) {
  const label =
    score === null
      ? 'No score yet'
      : zero
        ? `${formatPoints(score)}, 95% interval ${low === null ? '—' : formatPoints(low)} to ${high === null ? '—' : formatPoints(high)}`
        : `${formatScore(score)}, 95% interval ${formatScore(low)} to ${formatScore(high)}`;
  const from = low === null ? null : axisPct(low, min, max);
  const to = high === null ? null : axisPct(high, min, max);
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a drawing made of elements: an <img> has no children
    <div role="img" aria-label={label} className={cn('relative h-5 w-full', className)}>
      {/* The axis: a hairline with its quarters, so bands of different rows can be read against each other. */}
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
      {[0, 25, 50, 75, 100].map((at) => (
        <div
          key={at}
          className={cn(
            'absolute top-1/2 h-2 w-px -translate-y-1/2 bg-border',
            at === 0 && 'left-0',
            at === 100 && 'right-0',
          )}
          style={at === 0 || at === 100 ? undefined : { left: `${at}%` }}
        />
      ))}
      {zero && (
        <div
          className="absolute inset-y-0 w-px bg-foreground/50"
          style={{ left: `${axisPct(0, min, max)}%` }}
          aria-hidden="true"
        />
      )}
      {from !== null && to !== null && (
        <div
          className="absolute top-1/2 h-2.5 min-w-1 -translate-y-1/2 rounded-full bg-tone-blue/35 ring-1 ring-tone-blue/50"
          style={{ left: `${from}%`, width: `${Math.max(0, to - from)}%` }}
        />
      )}
      {score !== null && (
        <div
          className="absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-tone-blue shadow-[0_0_6px] shadow-tone-blue/60"
          style={{ left: `${axisPct(score, min, max)}%` }}
        />
      )}
    </div>
  );
}

/** The ticks of the shared 0–100 % axis, for the head of a column of `ScoreInterval`s. */
export function AxisTicks({ className }: { readonly className?: string }) {
  return (
    <div
      className={cn('relative h-4 w-full text-[0.65rem] font-normal text-faint-foreground', className)}
      aria-hidden="true"
    >
      <span className="absolute left-0">0</span>
      <span className="absolute left-1/2 -translate-x-1/2">50</span>
      <span className="absolute right-0">100%</span>
    </div>
  );
}
