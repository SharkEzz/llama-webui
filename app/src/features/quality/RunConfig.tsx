import { QUALITY_CATALOGUE, type QualityRun } from '@llama-webui/shared';
import { Cog } from 'lucide-react';
import type { ReactNode } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { modelName } from '@/features/bench/format';
import { fmt, formatInt } from '@/lib/format';

/** The value at `path` of a `/props` snapshot, when it is there. */
function at(props: Readonly<Record<string, unknown>>, path: ReadonlyArray<string>): unknown {
  let value: unknown = props;
  for (const key of path) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = Reflect.get(value, key) as unknown;
  }
  return value;
}

const numberAt = (props: Readonly<Record<string, unknown>>, path: ReadonlyArray<string>) => {
  const v = at(props, path);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/** llama-server's seeds that draw a new one for each request. */
const RANDOM_SEEDS = new Set([-1, 4_294_967_295]);

/** What the run measured: the model, how it was asked, the server and the dataset. */
export function RunConfig({ run }: { run: QualityRun }) {
  const { props } = run.server;
  const params = ['default_generation_settings', 'params'];
  // A sent setting, else the server's default from the snapshot of its /props.
  const setting = (sent: number | undefined, key: string, digits = 2) => {
    if (sent !== undefined) return `${fmt(sent, digits)} (sent)`;
    const value = numberAt(props, [...params, key]);
    return value === undefined ? '—' : `${fmt(value, digits)} (server)`;
  };
  const seed = run.sampling.seed ?? numberAt(props, [...params, 'seed']);
  const slots = numberAt(props, ['total_slots']);
  const context = numberAt(props, ['default_generation_settings', 'n_ctx']);
  const build = at(props, ['build_info']);
  const catalogue = QUALITY_CATALOGUE[run.benchmark];

  return (
    <GlassCard title="What produced it" icon={Cog}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <Row label="Model">
          <span className="font-mono text-xs" title={run.server.modelPath ?? undefined}>
            {run.server.modelPath ? modelName(run.server.modelPath) : '—'}
          </span>
        </Row>
        <Row label="Profile">
          {run.server.profileName ?? 'External server'}
          {run.server.command && (
            <pre className="mt-1 max-h-24 overflow-auto rounded-md bg-well p-2 font-mono text-[0.7rem] leading-relaxed whitespace-pre-wrap text-muted-foreground inset-shadow-well">
              {run.server.command}
            </pre>
          )}
        </Row>
        <Row label="Sampling">
          <span>
            temperature {setting(run.sampling.temperature, 'temperature')} · top-p {setting(undefined, 'top_p')} · top-k{' '}
            {setting(undefined, 'top_k', 0)} · max tokens{' '}
            {run.sampling.maxTokens === undefined
              ? `${formatInt(catalogue.maxTokens)} (default)`
              : `${formatInt(run.sampling.maxTokens)} (sent)`}{' '}
            · seed {seed === undefined ? '—' : RANDOM_SEEDS.has(seed) ? 'random' : String(seed)}
          </span>
        </Row>
        <Row label="Server">
          <span>
            {slots === undefined ? '—' : `${slots} ${slots === 1 ? 'slot' : 'slots'}`} · context{' '}
            {context === undefined ? '—' : formatInt(context)} · concurrency {run.concurrency}
            {typeof build === 'string' && ` · build ${build}`}
          </span>
        </Row>
        <Row label="Dataset">
          <span>
            {catalogue.source}
            <span className="font-mono text-xs text-muted-foreground">
              {' '}
              {run.datasetVersion === '' ? '' : `@ ${run.datasetVersion.slice(0, 12)}`} · prompt v{run.promptVersion}
            </span>
          </span>
        </Row>
      </dl>
    </GlassCard>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
