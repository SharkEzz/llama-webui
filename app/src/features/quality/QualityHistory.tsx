import {
  QUALITY_CATALOGUE,
  type QualityBenchmark,
  type QualityLive,
  type QualityRun,
  type QualityRunStatus,
} from '@llama-webui/shared';
import { ArrowUpRight, GitCompare, History, MoreHorizontal, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GlassCard } from '@/components/glass/GlassCard';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { modelName } from '@/features/bench/format';
import { formatInt, formatShortDate } from '@/lib/format';
import { resumable, STATUS_LABEL, useQuality } from '@/lib/quality';
import { compareHref } from './form';
import { formatHalfWidth, formatScore } from './format';
import { canCompare } from './rows';
import { AxisTicks, ScoreInterval } from './ScoreInterval';

const STATUS_VARIANT: Record<QualityRunStatus, 'secondary' | 'outline' | 'destructive'> = {
  preparing: 'secondary',
  running: 'secondary',
  done: 'outline',
  cancelled: 'secondary',
  interrupted: 'secondary',
  failed: 'destructive',
};

const active = (run: QualityRun) => run.status === 'preparing' || run.status === 'running';

/**
 * The runs of one benchmark (two benchmarks' scores do not compare), each interval on the shared 0–100 % axis: the
 * column reads as one chart. Two ticked runs open the comparison; a row opens its run.
 */
export function QualityHistory() {
  const stored = useQuality((s) => s.runs);
  const live = useQuality((s) => s.live);
  // The run in progress is republished only when its status changes: its row reads the live score meanwhile.
  const runs = live === null ? stored : stored.map((r) => (r.id === live.runId ? withLive(r, live) : r));
  const loaded = useQuality((s) => s.loaded);
  // Null: the benchmark of the newest run.
  const [picked, setPicked] = useState<QualityBenchmark | null>(null);
  const [ticked, setTicked] = useState<readonly number[]>([]);
  const [deleting, setDeleting] = useState<QualityRun | null>(null);
  const navigate = useNavigate();

  const present = QualityBenchmarkOrder.filter((b) => runs.some((r) => r.benchmark === b));
  const benchmark = picked ?? runs[0]?.benchmark ?? 'mmlu-pro';
  const shown = runs.filter((r) => r.benchmark === benchmark);
  // A run deleted elsewhere leaves the selection by itself.
  const selected = shown.filter((r) => ticked.includes(r.id));
  const comparable = canCompare(selected);

  const toggle = (id: number) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));

  return (
    <GlassCard
      title="History"
      icon={History}
      actions={
        <>
          {present.length > 1 && (
            <Select
              items={present.map((b) => ({ value: b, label: QUALITY_CATALOGUE[b].label }))}
              value={benchmark}
              onValueChange={(v) => {
                if (v === null) return;
                setPicked(v);
                setTicked([]);
              }}
            >
              <SelectTrigger className="w-40" aria-label="Benchmark">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {present.map((b) => (
                  <SelectItem key={b} value={b}>
                    {QUALITY_CATALOGUE[b].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Tooltip>
            <TooltipTrigger render={<span />}>
              <Button
                size="sm"
                variant="outline"
                disabled={!comparable.ok}
                onClick={() => void navigate(compareHref(selected))}
              >
                <GitCompare /> Compare ({selected.length})
              </Button>
            </TooltipTrigger>
            {!comparable.ok && <TooltipContent>{comparable.reason}</TooltipContent>}
          </Tooltip>
        </>
      }
    >
      {!loaded ? (
        <Skeleton className="h-32" />
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-sm text-muted-foreground">No runs yet. Pick a benchmark and start your first run.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => document.querySelector<HTMLInputElement>('#quality-benchmark input:checked')?.focus()}
          >
            <Play /> Pick a benchmark
          </Button>
        </div>
      ) : (
        <Table className="[&_td]:px-1.5 [&_th]:px-1.5">
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <span className="sr-only">Selection</span>
              </TableHead>
              <TableHead>Run</TableHead>
              <TableHead>Model</TableHead>
              <TableHead className="text-right">Questions</TableHead>
              <TableHead className="w-[28%] min-w-40 align-bottom">
                <span className="sr-only">Score and its 95% interval on a 0 to 100% axis</span>
                <AxisTicks />
              </TableHead>
              <TableHead className="text-right">Score</TableHead>
              <TableHead
                className="text-right"
                title="Answers without a letter the grader could read, and replies cut by max tokens"
              >
                Unparsed · truncated
              </TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-8">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => {
              const checked = ticked.includes(r.id);
              return (
                <TableRow key={r.id} className="relative" data-state={checked ? 'selected' : undefined}>
                  <TableCell className="relative z-10">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggle(r.id)}
                      aria-label={`Select run #${r.id} for comparison`}
                    />
                  </TableCell>
                  <TableCell className="num text-xs whitespace-nowrap">
                    {/* Stretched over the row: a click anywhere on it opens the run, as a real link. */}
                    <Link
                      to={`/quality/runs/${r.id}`}
                      className="font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                    >
                      #{r.id}
                    </Link>
                    <div className="text-[0.7rem] text-muted-foreground">{formatShortDate(r.createdAt)}</div>
                  </TableCell>
                  <TableCell className="max-w-44">
                    <div className="truncate font-mono text-xs" title={r.server.modelPath ?? undefined}>
                      {r.server.modelPath ? modelName(r.server.modelPath) : '—'}
                    </div>
                    <div className="truncate text-[0.7rem] text-muted-foreground">
                      {r.server.profileName ?? 'external server'}
                    </div>
                  </TableCell>
                  <TableCell className="text-right num text-xs whitespace-nowrap">
                    {formatInt(r.size)}
                    {r.samples > 1 && <span className="text-muted-foreground"> × {r.samples}</span>}
                  </TableCell>
                  <TableCell>
                    <ScoreInterval score={r.score} low={r.low} high={r.high} />
                  </TableCell>
                  <TableCell className="text-right num text-xs whitespace-nowrap">
                    <span className="font-semibold">{formatScore(r.score)}</span>
                    <span className="text-muted-foreground"> {formatHalfWidth(r.low, r.high)}</span>
                  </TableCell>
                  <TableCell className="text-right num text-xs whitespace-nowrap text-muted-foreground">
                    {formatInt(r.counts.unparsed)} · {formatInt(r.counts.truncated)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge run={r} />
                  </TableCell>
                  <TableCell className="relative z-10">
                    <RowMenu run={r} onDelete={() => setDeleting(r)} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete run #${deleting?.id ?? ''}?`}
        description="Its answers and score will be permanently deleted."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (deleting) await useQuality.getState().remove(deleting.id);
          setDeleting(null);
        }}
      />
    </GlassCard>
  );
}

/** A run with the score and the outcomes its live progress counts so far. */
const withLive = (run: QualityRun, live: QualityLive): QualityRun => ({
  ...run,
  score: live.score,
  low: live.low,
  high: live.high,
  counts: { ...run.counts, unparsed: live.unparsed, truncated: live.truncated },
});

const QualityBenchmarkOrder: ReadonlyArray<QualityBenchmark> = ['mmlu-pro', 'gpqa-diamond'];

function StatusBadge({ run }: { run: QualityRun }) {
  const badge = <Badge variant={STATUS_VARIANT[run.status]}>{STATUS_LABEL[run.status]}</Badge>;
  if (!run.error) return badge;
  return (
    <Tooltip>
      <TooltipTrigger render={<span />}>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-md">{run.error.message}</TooltipContent>
    </Tooltip>
  );
}

function RowMenu({ run, onDelete }: { run: QualityRun; onDelete: () => void }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" />} aria-label={`Actions for run #${run.id}`}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onClick={() => void navigate(`/quality/runs/${run.id}`)}>
          <ArrowUpRight /> Open
        </DropdownMenuItem>
        {resumable(run) && (
          <DropdownMenuItem onClick={() => void useQuality.getState().resume(run.id)}>
            <RotateCcw /> Resume
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={active(run)} onClick={onDelete}>
          <Trash2 /> Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
