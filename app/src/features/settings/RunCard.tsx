import {
  classifyLine,
  LLAMA_BUILD_STEPS,
  type LlamaBuildLine,
  type LlamaBuildRun,
  type LlamaBuildStep,
} from '@llama-webui/shared';
import { Check, Circle, CircleDot, Copy, Square, Terminal, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { LogList } from '@/features/logs/LogList';
import { LogRow } from '@/features/logs/LogRow';
import { errorMessage } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { formatDuration, formatInt } from '@/lib/format';
import { buildName, unlistedText, useLlamaCompile } from '@/lib/llamaCompile';
import { useNow } from '@/lib/useNow';
import { cn } from '@/lib/utils';

const STEP_LABEL: Record<LlamaBuildStep, string> = {
  source: 'Sources',
  configure: 'Configure',
  compile: 'Compile',
  install: 'Copy',
  check: 'Check',
};

const TITLE: Record<LlamaBuildRun['status'], string> = {
  running: 'Building',
  done: 'Last build',
  failed: 'Last build: failed',
  cancelled: 'Last build: cancelled',
};

/** The build in progress, or the last one: its steps, its progress and its output. */
export function RunCard({ run }: { run: LlamaBuildRun }) {
  const working = useLlamaCompile((s) => s.working);
  const cancel = useLlamaCompile((s) => s.cancel);
  const running = run.status === 'running';
  return (
    <GlassCard
      title={`${TITLE[run.status]} · ${buildName(run.version)}`}
      icon={Terminal}
      {...(running ? { tone: 'blue' as const } : {})}
      actions={
        running && (
          <Button variant="outline" size="sm" disabled={working === 'cancel'} onClick={() => void cancel()}>
            <Square /> {working === 'cancel' ? 'Cancelling…' : 'Cancel'}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <Steps run={run} />
          <span className="num text-xs text-muted-foreground">
            {run.finishedAt === null ? (
              <Elapsed since={run.startedAt} />
            ) : (
              formatDuration(run.finishedAt - run.startedAt)
            )}
          </span>
        </div>
        {run.progress !== null && running && <Compiled progress={run.progress} />}
        {run.error !== null && <p className="text-sm wrap-break-word text-destructive">{run.error}</p>}
        {run.devicesError !== undefined && (
          <p className="text-sm wrap-break-word text-warning">{unlistedText(run.devicesError)}</p>
        )}
        <Output key={run.startedAt} />
      </div>
    </GlassCard>
  );
}

function Elapsed({ since }: { since: number }) {
  return formatDuration(Math.max(0, useNow() - since));
}

function Compiled({ progress: { done, total } }: { progress: { done: number; total: number } }) {
  return (
    <div className="flex items-center gap-3">
      <Progress className="flex-1" aria-label="Compilation" value={total === 0 ? 0 : (100 * done) / total} />
      <span className="num text-xs text-muted-foreground">
        {formatInt(done)} / {formatInt(total)}
      </span>
    </div>
  );
}

type StepState = 'done' | 'now' | 'stopped' | 'next';

const ICON: Record<StepState, { icon: typeof Check; className: string; label: string }> = {
  done: { icon: Check, className: 'text-success', label: 'done' },
  now: { icon: CircleDot, className: 'text-primary-ink', label: 'in progress' },
  stopped: { icon: X, className: 'text-destructive', label: 'stopped here' },
  next: { icon: Circle, className: 'text-faint-foreground', label: 'to come' },
};

function Steps({ run }: { run: LlamaBuildRun }) {
  const at = LLAMA_BUILD_STEPS.indexOf(run.step);
  const stateOf = (i: number): StepState =>
    run.status === 'done' || i < at ? 'done' : i > at ? 'next' : run.status === 'running' ? 'now' : 'stopped';
  return (
    <ol aria-label="Steps" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {LLAMA_BUILD_STEPS.map((step, i) => {
        const { icon: Icon, className, label } = ICON[stateOf(i)];
        return (
          <li
            key={step}
            aria-current={i === at && run.status === 'running' ? 'step' : undefined}
            className={cn('flex items-center gap-1.5', stateOf(i) === 'next' && 'text-muted-foreground')}
          >
            <Icon className={cn('size-4', className)} aria-label={label} /> {STEP_LABEL[step]}
          </li>
        );
      })}
    </ol>
  );
}

const copyAll = async (lines: ReadonlyArray<LlamaBuildLine>) => {
  try {
    await copyText(lines.map((line) => line.text).join('\n'));
    toast.success('Output copied');
  } catch (e) {
    toast.error(errorMessage(e));
  }
};

/** What git, CMake and the compilers write; it follows the last line while it is in view. */
function Output() {
  const lines = useLlamaCompile((s) => s.lines);
  const [follow, setFollow] = useState(true);

  return (
    <div className="relative">
      <LogList
        label="Output of the build"
        className="h-72 overflow-y-auto rounded-md border border-border bg-well p-3"
        lines={lines}
        render={(line) => <LogRow line={{ ...line, level: classifyLine(line.text).level, kind: 'other' }} />}
        follow={follow}
        onFollow={setFollow}
      />
      <Button
        variant="secondary"
        size="icon-sm"
        className="absolute top-2 right-4"
        aria-label="Copy the output"
        onClick={() => void copyAll(lines)}
      >
        <Copy />
      </Button>
    </div>
  );
}
