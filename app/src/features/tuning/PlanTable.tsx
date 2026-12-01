import type { FitVerdict } from '@llama-webui/shared';
import { CircleAlert, CircleCheck, Play, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useFlags } from '@/lib/flags';
import { formatBytes, formatDuration, plural } from '@/lib/format';
import { presetName, usePresets } from '@/lib/presets';
import { useServer } from '@/lib/server';
import { invalidTexts, useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';
import { flagNames } from './actions';
import { StopServerDialog } from './StopServerDialog';

const SHOWN = 100;
const LONG_SECONDS = 3600;

const VERDICT: Record<FitVerdict, { label: string; className: string; icon: typeof CircleCheck }> = {
  fits: { label: 'fits', className: 'bg-success/15 text-success', icon: CircleCheck },
  tight: { label: 'tight', className: 'bg-warning/15 text-warning', icon: TriangleAlert },
  no: {
    label: 'does not fit',
    className: 'bg-destructive/10 text-destructive dark:bg-destructive/20',
    icon: CircleAlert,
  },
};

export function VerdictBadge({ verdict }: { verdict: FitVerdict }) {
  const v = VERDICT[verdict];
  return (
    <Badge variant="outline" className={cn('border-transparent', v.className)}>
      <v.icon /> {v.label}
    </Badge>
  );
}

/** What the sweep will run: each configuration with its estimated verdict, then the launch button. */
export function PlanTable() {
  const plan = useTuning((s) => s.plan);
  const planning = useTuning((s) => s.planning);
  const error = useTuning((s) => s.planError);
  const launching = useTuning((s) => s.launching);
  const busy = useTuning((s) => s.sweepLive !== null || s.sweeps.some((w) => w.status === 'running'));
  const external = useServer((s) => s.view?.state.kind === 'external');
  const invalid = useTuning((s) => invalidTexts(s.texts).length > 0);
  const [confirm, setConfirm] = useState(false);
  const { catalog } = useFlags();

  const launch = async (stopServer = false) => {
    const tuning = useTuning.getState();
    const name = presetName(usePresets.getState().presets, tuning.preset);
    if ((await tuning.launch({ presetName: name, namesOf: flagNames(catalog), stopServer })) === 'confirm') {
      setConfirm(true);
    }
  };

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!plan) return planning ? <Skeleton className="h-24" /> : null;

  const n = plan.items.length;
  const why =
    n === 0
      ? 'no configuration to run'
      : invalid
        ? 'a field of the Model card has an error'
        : busy
          ? 'a sweep is running'
          : external
            ? 'an external server is using the GPUs'
            : null;
  return (
    <div className="flex flex-col gap-3 border-t pt-4" aria-busy={planning}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm">
          <span className="num font-medium">{n}</span> {plural(n, 'configuration')}
          {plan.excluded > 0 && (
            <span className="text-muted-foreground">
              {' '}
              (<span className="num">{plan.excluded}</span> excluded: they do not fit)
            </span>
          )}
          {n > 0 && (
            <span className="text-muted-foreground">
              {' '}
              · ≈ <span className="num">{formatDuration(plan.estimatedSeconds * 1000)}</span>
            </span>
          )}
        </span>
        {plan.droppedTs > 0 && (
          <span className="text-xs text-muted-foreground">
            -ts ignored for {plan.droppedTs} {plural(plan.droppedTs, 'combination')} without the same number of devices
          </span>
        )}
        <Button
          className="ml-auto"
          disabled={why !== null || launching}
          title={why ?? undefined}
          onClick={() => void launch()}
        >
          <Play /> Run sweep
        </Button>
      </div>
      {why && n === 0 && (
        <p className="text-sm text-muted-foreground">
          Nothing to run:{' '}
          {plan.excluded > 0
            ? 'every configuration is excluded, check “Include configurations that do not fit”'
            : 'add some values'}
          .
        </p>
      )}
      {plan.estimatedSeconds > LONG_SECONDS && (
        <p className="flex items-center gap-2 text-sm text-warning">
          <TriangleAlert className="size-4" /> Long sweep: the server will stay stopped the whole time.
        </p>
      )}
      {n > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Configuration</TableHead>
              <TableHead>Verdict</TableHead>
              <TableHead>Estimated VRAM</TableHead>
              <TableHead className="text-right">RAM</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.items.slice(0, SHOWN).map((it, i) => (
              // oxlint-disable-next-line react/no-array-index-key -- labels are not unique: the index completes the key
              <TableRow key={it.label + i}>
                <TableCell className="num text-xs text-muted-foreground">{i + 1}</TableCell>
                <TableCell className="font-mono text-xs whitespace-normal">{it.label}</TableCell>
                <TableCell>
                  <VerdictBadge verdict={it.fit.verdict} />
                </TableCell>
                <TableCell className="num text-xs whitespace-normal">
                  {it.fit.vram.map((d) => (
                    <span key={d.device} className={cn('mr-3 inline-block', d.bytes > d.budget && 'text-destructive')}>
                      <span className="text-muted-foreground">{d.device}</span> {formatBytes(d.bytes)}
                    </span>
                  ))}
                </TableCell>
                <TableCell className="text-right num text-xs">{formatBytes(it.fit.ramBytes)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {n > SHOWN && <p className="text-xs text-muted-foreground">… and {n - SHOWN} more.</p>}
      <StopServerDialog open={confirm} onOpenChange={setConfirm} onConfirm={() => void launch(true)} />
    </div>
  );
}
