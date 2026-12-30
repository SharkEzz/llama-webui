import type { LlamaRequirements, LlamaTool } from '@llama-webui/shared';
import { CircleAlert, CircleCheck, CircleDashed, CircleX, RefreshCw, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { call, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';

/** What compiling llama.cpp needs of the machine, and what it has. */
export function RequirementsCard() {
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<LlamaRequirements | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    call((api) => api.llamaBuild.requirements(), { signal: ac.signal }).then(
      (reply) => {
        if (ac.signal.aborted) return;
        setFound(reply);
        setError(null);
      },
      (e: unknown) => !ac.signal.aborted && setError(errorMessage(e)),
    );
    return () => ac.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- round is a trigger: Check again reads the machine anew
  }, [round]);

  return (
    <GlassCard
      title="Build requirements"
      icon={Wrench}
      actions={
        <Button variant="secondary" size="sm" onClick={() => setRound((n) => n + 1)}>
          <RefreshCw /> Check again
        </Button>
      }
    >
      {error !== null ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : !found ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-3" aria-live="polite">
          <p className="text-sm text-muted-foreground">
            {found.ready
              ? 'This machine has what compiling llama.cpp needs.'
              : 'Something compiling llama.cpp needs is missing. Install it with your package manager, then check again.'}
          </p>
          <ul className="flex flex-col gap-2.5">
            {found.tools.map((tool) => (
              <Row
                key={tool.id}
                look={toolLook(tool)}
                label={tool.label}
                value={tool.status === 'missing' ? 'Not found' : (tool.version ?? 'Found')}
                title={tool.path}
                hint={tool.purpose}
              />
            ))}
            <DiskRow found={found} />
          </ul>
        </div>
      )}
    </GlassCard>
  );
}

function DiskRow({ found: { freeBytes, neededBytes } }: { found: LlamaRequirements }) {
  const look = freeBytes === null ? 'unknown' : freeBytes >= neededBytes ? 'ok' : 'bad';
  return (
    <Row
      look={look}
      label="Disk space"
      value={freeBytes === null ? 'Unknown' : `${formatBytes(freeBytes)} free`}
      title={null}
      hint={`About ${formatBytes(neededBytes, 0)} for the sources and a build.`}
    />
  );
}

type Look = 'ok' | 'bad' | 'optional' | 'unknown';

const toolLook = (tool: LlamaTool): Look => (tool.status === 'ok' ? 'ok' : tool.required ? 'bad' : 'optional');

const ICONS = {
  ok: <CircleCheck aria-label="Present" className="mt-0.5 size-4 shrink-0 text-success" />,
  bad: <CircleX aria-label="Required" className="mt-0.5 size-4 shrink-0 text-destructive" />,
  optional: <CircleDashed aria-label="Optional" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
  unknown: <CircleAlert aria-label="Unknown" className="mt-0.5 size-4 shrink-0 text-warning" />,
} satisfies Record<Look, unknown>;

function Row(props: { look: Look; label: string; value: string; title: string | null; hint: string }) {
  return (
    <li className="flex items-start gap-2.5 text-sm">
      {ICONS[props.look]}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline justify-between gap-3">
          <span>{props.label}</span>
          <span className="num text-muted-foreground" title={props.title ?? undefined}>
            {props.value}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">{props.hint}</span>
      </div>
    </li>
  );
}
