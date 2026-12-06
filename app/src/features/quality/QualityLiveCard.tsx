import { QUALITY_CATALOGUE, type QualityRun } from '@llama-webui/shared';
import { Activity, ArrowUpRight, Square } from 'lucide-react';
import { Link } from 'react-router';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { modelName } from '@/features/bench/format';
import { formatDuration, formatInt, plural } from '@/lib/format';
import { STATUS_LABEL, useQuality } from '@/lib/quality';
import { useNow } from '@/lib/useNow';
import { formatHalfWidth, formatScore, type OutcomeTally, outcomeTally } from './format';
import { ScoreInterval } from './ScoreInterval';

/** What a card shows: the progress, the outcomes each counted once, the score. */
interface Tally extends OutcomeTally {
  readonly done: number;
  readonly total: number;
  readonly score: number | null;
  readonly low: number | null;
  readonly high: number | null;
}

/** The run in progress (its score so far, its progress, Cancel), otherwise the last run's summary. */
export function QualityLiveCard() {
  const live = useQuality((s) => s.live);
  const runs = useQuality((s) => s.runs);
  const loaded = useQuality((s) => s.loaded);
  const run = live ? runs.find((r) => r.id === live.runId) : runs[0];

  if (!live) {
    return (
      <GlassCard
        title="Last run"
        icon={Activity}
        actions={
          run && (
            <Button variant="ghost" size="sm" nativeButton={false} render={<Link to={`/quality/runs/${run.id}`} />}>
              Open run <ArrowUpRight />
            </Button>
          )
        }
      >
        {!run ? (
          <p className="text-sm text-muted-foreground">
            {loaded ? 'No runs yet. The score of your first run will show here.' : 'Loading…'}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <RunLine run={run} status={STATUS_LABEL[run.status]} />
            <Score tally={tallyOf(run)} />
            <Counts tally={tallyOf(run)} />
            {run.error && <p className="text-sm text-destructive">{run.error.message}</p>}
          </div>
        )}
      </GlassCard>
    );
  }

  const tally: Tally = { ...live, ...outcomeTally(live) };
  return (
    <GlassCard
      title="Running"
      icon={Activity}
      tone="blue"
      actions={
        <Button variant="outline" size="sm" onClick={() => void useQuality.getState().cancel(live.runId)}>
          <Square /> Cancel
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {run && <RunLine run={run} status={run.status === 'preparing' ? 'Preparing the dataset…' : undefined} />}
        <Score tally={tally} />
        <RunProgress run={run} tally={tally} etaMs={live.etaMs} />
        <Counts tally={tally} />
      </div>
    </GlassCard>
  );
}

const tallyOf = (run: QualityRun): Tally => ({
  ...run.counts,
  ...outcomeTally(run.counts),
  score: run.score,
  low: run.low,
  high: run.high,
});

function RunLine({ run, status }: { run: QualityRun; status?: string | undefined }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="secondary">{QUALITY_CATALOGUE[run.benchmark].label}</Badge>
      <span className="num text-xs text-muted-foreground">
        {formatInt(run.size)} {plural(run.size, 'question')}
        {run.samples > 1 && ` × ${run.samples} samples`}
      </span>
      <span className="min-w-0 truncate font-mono text-sm" title={run.server.modelPath ?? undefined}>
        {run.server.modelPath ? modelName(run.server.modelPath) : 'unknown model'}
      </span>
      {status && <span className="text-xs text-muted-foreground">{status}</span>}
    </div>
  );
}

/** The score in large type, its half-width, and the interval on the 0–100 % axis. */
function Score({ tally }: { tally: Tally }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <span className="num text-4xl font-semibold tracking-tight">{formatScore(tally.score)}</span>
        <span className="num text-sm text-muted-foreground">{formatHalfWidth(tally.low, tally.high)}</span>
        {tally.score !== null && <span className="text-xs text-faint-foreground">95% interval</span>}
      </div>
      <ScoreInterval score={tally.score} low={tally.low} high={tally.high} />
    </div>
  );
}

function RunProgress({ run, tally, etaMs }: { run: QualityRun | undefined; tally: Tally; etaMs: number | null }) {
  const now = useNow(1000);
  const since = run?.startedAt ?? run?.createdAt;
  const pct = tally.total === 0 ? null : Math.round((tally.done / tally.total) * 100);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="num font-medium">
          {formatInt(tally.done)} / {formatInt(tally.total)}
        </span>
        <span className="num text-xs text-muted-foreground">
          {since !== undefined && `${formatDuration(now - since)} elapsed`}
          {etaMs !== null && ` · about ${formatDuration(etaMs)} left`}
        </span>
      </div>
      <Progress value={pct} aria-label="Quality run progress" />
    </div>
  );
}

const COUNTS: ReadonlyArray<{
  key: 'correct' | 'wrong' | 'unparsed' | 'truncated' | 'error';
  label: string;
  dot: string;
}> = [
  { key: 'correct', label: 'Correct', dot: 'bg-tone-teal' },
  { key: 'wrong', label: 'Wrong', dot: 'bg-tone-rose' },
  { key: 'unparsed', label: 'Unparsed', dot: 'bg-tone-amber' },
  { key: 'truncated', label: 'Truncated', dot: 'bg-tone-amber/60' },
  { key: 'error', label: 'Errors', dot: 'bg-muted-foreground' },
];

/** The outcomes so far, each counted once: they add up to the items done. */
function Counts({ tally }: { tally: Tally }) {
  return (
    <dl className="grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5">
      {COUNTS.map(({ key, label, dot }) => (
        <div key={key} className="flex flex-col gap-0.5">
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 rounded-full ${dot}`} aria-hidden="true" />
            {label}
          </dt>
          <dd className="num text-base font-semibold">{formatInt(tally[key])}</dd>
        </div>
      ))}
    </dl>
  );
}
