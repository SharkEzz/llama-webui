import type { QualityComparison } from '@llama-webui/shared';
import { Scale } from 'lucide-react';
import { GlassCard } from '@/components/glass/GlassCard';
import { formatInt, num, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { bounded, differLine, verdictAxis, verdictText } from './compare';
import { formatPoints } from './format';
import type { CompareFilter } from './rows';
import { ScoreInterval } from './ScoreInterval';

/** B − A in points on the common questions, its interval on an axis around 0, the verdict in words. */
export function CompareVerdict({
  comparison,
  counts,
}: {
  comparison: QualityComparison;
  counts: Record<CompareFilter, number> | null;
}) {
  const { min, max } = verdictAxis(comparison);
  const reach = num(1).format(max * 100);
  return (
    <GlassCard title="Verdict" icon={Scale}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span
            className={cn(
              'num text-4xl font-semibold tracking-tight',
              comparison.significant &&
                comparison.diff !== null &&
                (comparison.diff > 0 ? 'text-tone-teal' : 'text-tone-rose'),
            )}
          >
            {comparison.diff === null ? '—' : formatPoints(comparison.diff)}
          </span>
          <span className="text-sm text-muted-foreground">
            B − A on {formatInt(comparison.common)} common {plural(comparison.common, 'question')}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <ScoreInterval
            score={comparison.diff}
            low={comparison.low === null ? null : bounded(comparison.low)}
            high={comparison.high === null ? null : bounded(comparison.high)}
            min={min}
            max={max}
            zero
            className="h-7"
          />
          <div className="relative h-4 text-[0.65rem] text-faint-foreground" aria-hidden="true">
            <span className="absolute left-0">−{reach} pts · A better</span>
            <span className="absolute left-1/2 -translate-x-1/2">0</span>
            <span className="absolute right-0">B better · +{reach} pts</span>
          </div>
        </div>
        <p className="text-sm">{verdictText(comparison)}</p>
        {counts && <p className="text-sm text-muted-foreground">{differLine(counts)}</p>}
      </div>
    </GlassCard>
  );
}
