import type { Compiled } from '@llama-webui/presets';
import { type BenchParams, FIELD_ORDER, fieldFlag, type PresetEvaluation, type SweepSpace } from '@llama-webui/shared';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { fmt } from '@/lib/format';
import { pinValue } from '../actions';

interface MachinePanelProps {
  compiled: Compiled;
  hasModel: boolean;
  evaluation: PresetEvaluation | null;
  evaluating: boolean;
  error: string | null;
  /** Held to the allow-list: its refusals are shown. */
  held: boolean;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

const Unresolved = () => (
  <p className="text-xs text-muted-foreground">Did not resolve: see the problems underlined in the code.</p>
);
const None = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;

function Rows({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-xs">
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="wrap-break-word">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const pinRows = (pins: BenchParams) =>
  FIELD_ORDER.flatMap((k) => (pins[k] === undefined ? [] : [[fieldFlag(k), pinValue(pins[k])] as const]));

const spaceRows = (space: SweepSpace) =>
  FIELD_ORDER.flatMap((k) => {
    const values: ReadonlyArray<unknown> = space[k] ?? [];
    return values.length > 0 ? [[fieldFlag(k), values.map(pinValue).join(' · ')] as const] : [];
  });

/** What a preset gives on this machine and the Tuning page's model, part by part. */
export function MachinePanel({ compiled, hasModel, evaluation, evaluating, error, held }: MachinePanelProps) {
  const reads = (
    <Part title="Reads">
      {compiled.reads.length === 0 && !compiled.dynamic ? (
        <None>Nothing: it gives the same on every machine and model.</None>
      ) : (
        <div className="flex flex-wrap gap-1">
          {compiled.dynamic && (
            <Badge variant="outline" className="border-primary/40 text-primary">
              dynamic
            </Badge>
          )}
          {compiled.reads.map((r) => (
            <Badge key={r} variant="secondary" className="font-mono">
              {r}
            </Badge>
          ))}
        </div>
      )}
    </Part>
  );
  if (!hasModel)
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Pick a model on the Tuning page to see this preset on this machine.
        </p>
        {reads}
      </div>
    );
  if (!evaluation)
    return (
      <div className="flex flex-col gap-4">
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : (
          <p className="text-sm text-muted-foreground">{evaluating ? 'Evaluating…' : 'Waiting for the evaluation…'}</p>
        )}
        {reads}
      </div>
    );

  const { objective, pins, estimate, score } = evaluation;
  const flags = estimate?.emits.flags ?? [];
  const env = Object.entries(estimate?.emits.env ?? {});
  const space = estimate ? spaceRows(estimate.space) : [];
  return (
    <div className={evaluating ? 'flex flex-col gap-4 opacity-70 transition-opacity' : 'flex flex-col gap-4'}>
      {reads}
      <Part title="Objective">
        {objective ? (
          <Rows
            rows={[
              ['ctxTarget', objective.ctxTarget === 'unlimited' ? 'unlimited' : fmt(objective.ctxTarget, 0)],
              ['ctxMin', fmt(objective.ctxMin, 0)],
              ['kvPreferred', objective.kvPreferred],
              ['ub', fmt(objective.ub, 0)],
              ['placement', objective.placement],
              ['ramOverflow', objective.ramOverflow],
            ]}
          />
        ) : (
          <Unresolved />
        )}
      </Part>
      <Part title="Pins">
        {pins ? pinRows(pins).length > 0 ? <Rows rows={pinRows(pins)} /> : <None>None.</None> : <Unresolved />}
      </Part>
      <Part title="Recommendation">
        {estimate ? (
          <Rows
            rows={[
              ['fits', estimate.ok ? 'yes' : (estimate.reason ?? 'no')],
              ['context', fmt(estimate.ctx, 0)],
              ['KV cache', estimate.kv],
              ['verdict', estimate.fit.verdict],
            ]}
          />
        ) : (
          <Unresolved />
        )}
      </Part>
      <Part title="Flags">
        {!estimate ? (
          <Unresolved />
        ) : flags.length > 0 ? (
          <Rows rows={flags.map((f) => [f.flag, f.value ?? ''] as const)} />
        ) : (
          <None>None.</None>
        )}
      </Part>
      <Part title="Variables">
        {!estimate ? <Unresolved /> : env.length > 0 ? <Rows rows={env} /> : <None>None.</None>}
      </Part>
      <Part title="Search space">
        {!estimate ? <Unresolved /> : space.length > 0 ? <Rows rows={space} /> : <None>None.</None>}
      </Part>
      <Part title="Score">
        {score === null ? <Unresolved /> : <code className="font-mono text-xs wrap-break-word">{score}</code>}
      </Part>
      {held && (
        <Part title="Refusals">
          {evaluation.refusals.length > 0 ? (
            <ul className="flex flex-col gap-1 text-xs text-destructive">
              {evaluation.refusals.map((r) => (
                <li key={`${r.kind}:${r.name}`}>{r.message}</li>
              ))}
            </ul>
          ) : (
            <None>None: every flag and variable is on the allow-list.</None>
          )}
        </Part>
      )}
    </div>
  );
}
