import type { CompatCheck, CompatReport } from '@llama-webui/shared';
import { CircleAlert, CircleCheck, CircleDashed, CircleX, ListChecks, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { call, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  byGroup,
  columns,
  GROUP_LABEL,
  type ScoreTone,
  scoreText,
  scoreTone,
  skippedByReason,
  summary,
  versions,
} from './compatLook';

const SCORE_TONE: Record<ScoreTone, string> = {
  all: 'text-success',
  some: 'text-warning',
  none: 'text-muted-foreground',
};

/**
 * The compatibility check of the llama.cpp build in use: on demand, what llama-webui relies on (the llama-server
 * binary, llama-bench, the API of the running llama-server), each as a check that passes, fails or is skipped.
 */
export function CompatCard() {
  const [report, setReport] = useState<CompatReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [chat, setChat] = useState(false);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      setReport(await call((api) => api.compat.run({ payload: { chat } })));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <GlassCard
      title="Compatibility"
      icon={ListChecks}
      actions={
        <Button variant="secondary" size="sm" disabled={running} onClick={() => void run()}>
          <ListChecks /> {running ? 'Checking…' : report ? 'Run again' : 'Run checks'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Checks that this llama.cpp build still gives what llama-webui relies on: the flags of llama-server and
          llama-bench, and the API of the running llama-server.
        </p>
        <div className="flex flex-col gap-1">
          {/* A native label around the checkbox: the Label component would split the chunk every page loads. */}
          <label htmlFor="compat-chat" className="flex w-fit cursor-pointer items-center gap-3 text-sm">
            <Checkbox
              id="compat-chat"
              checked={chat}
              disabled={running}
              onCheckedChange={(checked) => setChat(checked)}
              aria-describedby="compat-chat-hint"
            />
            Also ask a short reply
          </label>
          <p id="compat-chat-hint" className="pl-7 text-xs text-muted-foreground">
            Checks the streamed chat reply and its timings. The request takes a slot and replaces the context cached
            there. llama-server restores it from its prompt cache (
            <code className="whitespace-nowrap">--cache-ram</code>, on by default); with that cache off or full, the
            next message of a conversation in progress reprocesses its whole history.
          </p>
        </div>
        {error !== null && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>Could not run the checks</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {report && <Report report={report} />}
      </div>
    </GlassCard>
  );
}

function Report({ report }: { report: CompatReport }) {
  const { pass, fail, skipped } = columns(report);
  return (
    <div className="flex flex-col gap-4 border-t border-border pt-4" aria-live="polite">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className={cn('num text-4xl font-semibold tracking-tight', SCORE_TONE[scoreTone(report)])}>
          {scoreText(report)}
        </span>
        <div className="flex min-w-0 flex-col text-sm">
          <span>{summary(report)}</span>
          <span className="text-xs text-muted-foreground">{versions(report)}</span>
        </div>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Column title="Compatible" icon={CircleCheck} tone="text-success" checks={pass} empty="No check passes." />
        <Column title="Incompatible" icon={CircleX} tone="text-destructive" checks={fail} empty="No check fails." />
      </div>
      {skipped.length > 0 && (
        <section className="flex flex-col gap-2 text-muted-foreground" aria-label="Skipped checks">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <CircleDashed className="size-4" aria-hidden="true" />
            Skipped <span className="num font-normal">({skipped.length})</span>
          </h3>
          <ul className="flex flex-col gap-1.5 text-xs">
            {skippedByReason(skipped).map((group) => (
              <li key={group.reason}>
                <span className="text-foreground/80">{group.reason}:</span>{' '}
                {group.checks.map((check) => check.label).join(', ')}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Column({
  title,
  icon: Icon,
  tone,
  checks,
  empty,
}: {
  title: string;
  icon: LucideIcon;
  tone: string;
  checks: CompatCheck[];
  empty: string;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-md bg-well p-3 inset-shadow-well" aria-label={title}>
      <h3 className={cn('flex items-center gap-1.5 text-sm font-medium', tone)}>
        <Icon className="size-4" aria-hidden="true" />
        {title} <span className="num font-normal">({checks.length})</span>
      </h3>
      {checks.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        byGroup(checks).map((entry) => (
          <div key={entry.group} className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium text-muted-foreground">{GROUP_LABEL[entry.group]}</h4>
            <ul className="flex flex-col gap-1.5">
              {entry.checks.map((check) => (
                <li key={check.id} className="flex items-start gap-2 text-sm">
                  <Icon className={cn('mt-0.5 size-3.5 shrink-0', tone)} aria-hidden="true" />
                  <div className="flex min-w-0 flex-col">
                    <span>{check.label}</span>
                    {check.detail !== null && (
                      <span className="text-xs wrap-break-word text-muted-foreground">{check.detail}</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
