import { type LlamaBuild, KEPT_BUILDS } from '@llama-webui/shared';
import { Package, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatBytes, formatDuration, formatShortDate } from '@/lib/format';
import { buildName, unlistedText, useLlamaCompile } from '@/lib/llamaCompile';

/** The builds llama-webui made: which one is in use, and the way back to another. */
export function BuildsCard({ builds }: { builds: ReadonlyArray<LlamaBuild> }) {
  return (
    <GlassCard title="Builds" icon={Package}>
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col">
          {builds.map((build) => (
            <BuildRow key={build.id} build={build} />
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          The last {KEPT_BUILDS} builds are kept, with the one in use. The others are deleted when a new build ends.
        </p>
      </div>
    </GlassCard>
  );
}

function BuildRow({ build }: { build: LlamaBuild }) {
  const use = useLlamaCompile((s) => s.use);
  const remove = useLlamaCompile((s) => s.remove);
  const { version, error, devicesError, active, running } = build;
  const name = buildName(version);
  const changed = Object.entries(build.values).map(([key, value]) => `${key}=${value}`);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border py-2.5 first:pt-0 last:border-b-0">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="num font-medium" title={version.title}>
            {name}
          </span>
          {active && <Badge>In use</Badge>}
          {running && !active && <Badge variant="secondary">Running</Badge>}
          {error !== null && <Badge variant="destructive">Does not run</Badge>}
          {devicesError !== undefined && (
            <Badge variant="outline" className="text-warning">
              GPUs not listed
            </Badge>
          )}
        </span>
        <span className="num text-xs text-muted-foreground">
          {formatShortDate(build.at)} · {formatBytes(build.sizeBytes, 0)} · built in {formatDuration(build.durationMs)}
        </span>
        <span className="text-xs wrap-break-word text-muted-foreground">
          {changed.length === 0 ? 'Default options' : <span className="font-mono">{changed.join(' ')}</span>}
        </span>
        {error !== null && <span className="text-xs wrap-break-word text-destructive">{error}</span>}
        {devicesError !== undefined && (
          <span className="text-xs wrap-break-word text-warning">{unlistedText(devicesError)}</span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        {!active && error === null && (
          <Button variant="secondary" size="sm" onClick={() => void use(build)}>
            Use this build
          </Button>
        )}
        {!active && !running && (
          <ConfirmDialog
            title={`Delete the build ${name}?`}
            description={`Its programs are removed from the disk (${formatBytes(build.sizeBytes, 0)}). Compiling the same version again with the same options makes it again.`}
            confirmLabel="Delete"
            destructive
            onConfirm={() => remove(build.id)}
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label={`Delete the build ${name}`}>
                <Trash2 />
              </Button>
            }
          />
        )}
      </div>
    </li>
  );
}
