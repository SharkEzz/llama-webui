import { QUALITY_CATALOGUE, type QualityRun, runDuration } from '@llama-webui/shared';
import { ClipboardCheck, GitCompare, MoreHorizontal, RotateCcw, Square, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDuration, formatInt, formatShortDate, plural } from '@/lib/format';
import { resumable, STATUS_LABEL, useQuality } from '@/lib/quality';
import { stem } from '@/lib/stem';
import { useNow } from '@/lib/useNow';
import { cn } from '@/lib/utils';
import { compareHref } from './form';
import { formatHalfWidth, formatScore, outcomeTally } from './format';
import { OUTCOME_LOOK, OUTCOMES } from './outcomes';
import { ScoreInterval } from './ScoreInterval';

const active = (run: QualityRun) => run.status === 'preparing' || run.status === 'running';

/** The run's score and outcomes, its status, and what can be done with it. */
export function RunHeader({ run }: { run: QualityRun }) {
  const navigate = useNavigate();
  const runs = useQuality((s) => s.runs);
  const [deleting, setDeleting] = useState(false);
  const now = useNow(1000);
  const others = runs.filter(
    (r) => r.id !== run.id && r.benchmark === run.benchmark && r.promptVersion === run.promptVersion,
  );
  const tally = outcomeTally(run.counts);
  // A run that stopped without an end (its process killed) has no known duration past its start.
  const duration = runDuration(run, active(run) ? now : (run.startedAt ?? now));

  return (
    <GlassCard
      title={`Run #${run.id}`}
      icon={ClipboardCheck}
      actions={
        <>
          {active(run) && (
            <Button size="sm" variant="outline" onClick={() => void useQuality.getState().cancel(run.id)}>
              <Square /> Cancel
            </Button>
          )}
          {resumable(run) && (
            <Button size="sm" variant="outline" onClick={() => void useQuality.getState().resume(run.id)}>
              <RotateCcw /> Resume
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="outline" disabled={others.length === 0} />}>
              <GitCompare /> Compare…
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-64">
              <DropdownMenuLabel>Compare with</DropdownMenuLabel>
              {others.map((o) => (
                <DropdownMenuItem key={o.id} onClick={() => void navigate(compareHref([run, o]))}>
                  <span className="num text-xs text-muted-foreground">#{o.id}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {o.server.modelPath ? stem(o.server.modelPath) : '—'}
                  </span>
                  <span className="num text-xs">{formatScore(o.score)}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon-sm" />}
              aria-label={`Actions for run #${run.id}`}
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" disabled={active(run)} onClick={() => setDeleting(true)}>
                <Trash2 /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <Badge variant={run.status === 'failed' ? 'destructive' : 'secondary'}>{STATUS_LABEL[run.status]}</Badge>
          <span className="num">{formatShortDate(run.createdAt)}</span>
          {duration !== null && <span className="num">{formatDuration(duration)}</span>}
          <span className="num">
            {formatInt(run.tokens)} {plural(run.tokens, 'token')}
          </span>
          {run.samples > 1 && <span className="num">{run.samples} samples per question</span>}
        </div>
        {run.error && <p className="text-sm text-destructive">{run.error.message}</p>}

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2">
            <span className="num text-5xl font-semibold tracking-tight">{formatScore(run.score)}</span>
            <span className="num text-sm text-muted-foreground">{formatHalfWidth(run.low, run.high)}</span>
            {run.score !== null && <span className="text-xs text-faint-foreground">95% interval</span>}
          </div>
          <ScoreInterval score={run.score} low={run.low} high={run.high} />
        </div>

        <div className="flex flex-col gap-2">
          {/* The answers by outcome, each counted once; what is left to ask stays empty. */}
          <div className="flex h-2.5 overflow-hidden rounded-full bg-well inset-shadow-well" aria-hidden="true">
            {OUTCOMES.map((o) =>
              tally[o] === 0 ? null : (
                <div
                  key={o}
                  className={OUTCOME_LOOK[o].dot}
                  style={{ width: `${(tally[o] / Math.max(1, run.counts.total)) * 100}%` }}
                />
              ),
            )}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {OUTCOMES.map((o) => (
              <li key={o} className="flex items-center gap-1.5">
                <span className={cn('size-2 rounded-full', OUTCOME_LOOK[o].dot)} aria-hidden="true" />
                <span className="text-muted-foreground">{OUTCOME_LOOK[o].label}</span>
                <span className="num font-medium">{formatInt(tally[o])}</span>
              </li>
            ))}
            {run.counts.done < run.counts.total && (
              <li className="num text-muted-foreground">
                {formatInt(run.counts.total - run.counts.done)} not asked yet
              </li>
            )}
          </ul>
          <p className="sr-only">
            {QUALITY_CATALOGUE[run.benchmark].label}: {formatInt(run.counts.done)} of {formatInt(run.counts.total)}{' '}
            answers.
          </p>
        </div>
      </div>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete run #${run.id}?`}
        description="Its answers and score will be permanently deleted."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (await useQuality.getState().remove(run.id)) void navigate('/quality');
        }}
      />
    </GlassCard>
  );
}
