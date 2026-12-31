import {
  LLAMA_CPP_URL,
  type LlamaBuildStatus,
  type LlamaVersion,
  type Settings,
  UPDATE_CHECK_HOURS,
} from '@llama-webui/shared';
import { Download, ExternalLink, RefreshCw, Tag } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDate, formatInt, formatShortDate, plural } from '@/lib/format';
import { useLlamaBuild } from '@/lib/llamaBuild';
import { startCompileSync, useLlamaCompile } from '@/lib/llamaCompile';
import type { SettingsChange } from '@/lib/settings';
import { BuildCard } from './BuildCard';
import { BuildsCard } from './BuildsCard';
import { versionName } from './commits';
import { CommitsCard } from './CommitsCard';
import { SwitchRow } from './fields';
import { RequirementsCard } from './RequirementsCard';
import { RunCard } from './RunCard';

/** The llama.cpp in use against the one on GitHub, the builds made from it, and what compiling it needs. */
export function LlamaCppTab({
  settings,
  save,
}: {
  settings: Settings;
  save: (change: SettingsChange) => Promise<boolean>;
}) {
  const status = useLlamaBuild((s) => s.status);
  // The binary setting may have changed since the page opened.
  useEffect(() => {
    void useLlamaBuild.getState().load();
    startCompileSync();
    void useLlamaCompile.getState().load();
  }, []);
  const run = useLlamaCompile((s) => s.run);
  const builds = useLlamaCompile((s) => s.builds);

  if (!status) return <Skeleton className="h-72" />;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <VersionCard status={status}>
          <SwitchRow
            id="checkLlamaUpdates"
            label="Check llama.cpp for updates"
            hint={`Asks GitHub, when the Settings page opens and at most every ${UPDATE_CHECK_HOURS} hours, whether llama.cpp has new commits. Off: only the Check for updates button does.`}
            checked={settings.checkLlamaUpdates}
            onChange={(checkLlamaUpdates) => void save({ checkLlamaUpdates })}
          />
        </VersionCard>
        <RequirementsCard />
      </div>
      {status.latest && <BuildCard latest={status.latest.id} />}
      {run && <RunCard run={run} />}
      {builds && builds.length > 0 && <BuildsCard builds={builds} />}
      {status.current && status.latest && <CommitsCard versions={`${status.current.id}:${status.latest.id}`} />}
    </div>
  );
}

function VersionCard({ status, children }: { status: LlamaBuildStatus; children: ReactNode }) {
  const working = useLlamaBuild((s) => s.working);
  const check = useLlamaBuild((s) => s.check);
  return (
    <GlassCard
      title="Version"
      icon={Tag}
      actions={
        status.cloned && (
          <Button variant="secondary" size="sm" disabled={working !== null} onClick={() => void check()}>
            <RefreshCw /> {working === 'check' ? 'Checking…' : 'Check for updates'}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-5">
        {status.cloned ? <Versions status={status} /> : <NotCloned status={status} />}
        {status.cloned && children}
      </div>
    </GlassCard>
  );
}

function NotCloned({ status }: { status: LlamaBuildStatus }) {
  const working = useLlamaBuild((s) => s.working);
  const clone = useLlamaBuild((s) => s.clone);
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <p>
        Your build: <span className="num font-medium">{status.build ?? 'unknown'}</span>
      </p>
      <p className="text-muted-foreground">
        Download the history of llama.cpp (about 65 MB) to see how far behind your build is, and what changed since.
        llama-webui keeps its own copy in <code className="font-mono text-xs break-all">{status.path}</code>: a checkout
        you already have is not touched.
      </p>
      <Button size="sm" disabled={working !== null} onClick={() => void clone()}>
        <Download /> {working === 'clone' ? 'Downloading…' : 'Download llama.cpp'}
      </Button>
    </div>
  );
}

function Versions({ status }: { status: LlamaBuildStatus }) {
  const { build, current, latest, behind, checkedAt, error } = status;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-lg font-semibold tracking-tight" aria-live="polite">
        {behind === null
          ? 'Cannot tell how far behind your build is'
          : behind === 0
            ? 'Up to date'
            : `${formatInt(behind)} ${plural(behind, 'commit')} behind`}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Your build</dt>
        <dd className="min-w-0">
          {current ? (
            <Version version={current} />
          ) : build === null ? (
            'Unknown: llama-server --version cannot be read'
          ) : (
            `${build}, not a commit of ggml-org/llama.cpp`
          )}
        </dd>
        <dt className="text-muted-foreground">Latest</dt>
        <dd className="min-w-0">{latest ? <Version version={latest} /> : 'Unknown'}</dd>
      </dl>
      {error !== null && <p className="text-xs text-destructive">Last check failed: {error}</p>}
      {checkedAt !== null && <p className="text-xs text-muted-foreground">Last checked {formatShortDate(checkedAt)}</p>}
    </div>
  );
}

function Version({ version }: { version: LlamaVersion }) {
  return (
    <span className="flex min-w-0 flex-col">
      <a
        className="inline-flex w-fit items-center gap-1 num underline-offset-2 hover:underline"
        href={`${LLAMA_CPP_URL}/commit/${version.id}`}
        target="_blank"
        rel="noreferrer"
      >
        {versionName(version)} <ExternalLink aria-hidden="true" className="size-3" />
      </a>
      <span className="truncate text-xs text-muted-foreground" title={version.title}>
        {formatDate(version.at)} · {version.title}
      </span>
    </span>
  );
}
