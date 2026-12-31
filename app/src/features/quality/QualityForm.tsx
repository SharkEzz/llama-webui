import {
  QUALITY_CATALOGUE,
  type QualityBenchmark,
  type QualityBenchmarkEntry,
  type QualityDatasetState,
  type QualityEstimate,
  type QualitySamples,
  servesRequests,
} from '@llama-webui/shared';
import { ChevronRight, ClipboardCheck, ExternalLink, Play, Server } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useServerProps } from '@/features/chat/useServerProps';
import { call } from '@/lib/api';
import { useBench } from '@/lib/bench';
import { formatInt, plural } from '@/lib/format';
import { useQuality } from '@/lib/quality';
import { useServer } from '@/lib/server';
import { stem } from '@/lib/stem';
import { cn } from '@/lib/utils';
import { type AdvancedFields, EMPTY_ADVANCED, estimateText, requestOf, startBlocker } from './form';

/** Wait after the last change before asking for an estimate. */
const ESTIMATE_DEBOUNCE_MS = 300;
const SAMPLES: ReadonlyArray<QualitySamples> = [1, 2, 4, 8];

/** What each benchmark asks, in a line. */
const ABOUT: Record<QualityBenchmark, string> = {
  'mmlu-pro': 'Ten-choice questions across 14 subjects, from law to physics.',
  'gpqa-diamond': 'Graduate-level biology, chemistry and physics, four choices.',
};

const DATASET: Record<QualityDatasetState, string> = {
  cached: 'Cached',
  download: 'Downloads on first run',
  'token-required': 'Token required',
};

/** The form of a new run: benchmark, questions, samples, advanced settings, what will be asked, Start. */
export function QualityForm() {
  const benchmarks = useQuality((s) => s.benchmarks);
  const live = useQuality((s) => s.live);
  const benchLive = useBench((s) => s.live);
  const serving = useServer((s) => servesRequests(s.view?.state));
  const external = useServer((s) => s.view?.state.kind === 'external');
  const measurable = serving && !external;
  const [benchmark, setBenchmark] = useState<QualityBenchmark>('mmlu-pro');
  // Null: the benchmark's default size; set back to null when the benchmark changes (their sizes differ).
  const [size, setSize] = useState<number | null>(null);
  const [samples, setSamples] = useState<QualitySamples>(1);
  const [advanced, setAdvanced] = useState<AdvancedFields>(EMPTY_ADVANCED);
  const [invalid, setInvalid] = useState<{ field: keyof AdvancedFields; error: string } | null>(null);
  const [starting, setStarting] = useState(false);

  const entry = benchmarks.find((b) => b.id === benchmark);
  const chosenSize = size ?? entry?.defaultSize ?? QUALITY_CATALOGUE[benchmark].defaultSize;
  const blocker = startBlocker({
    serving,
    external,
    entry,
    qualityRunning: live !== null,
    benchRunning: benchLive !== null,
  });

  const start = async () => {
    const built = requestOf({ benchmark, size: chosenSize, samples, advanced });
    if ('field' in built) {
      setInvalid(built);
      return;
    }
    setInvalid(null);
    setStarting(true);
    try {
      await useQuality.getState().start(built.request);
    } finally {
      setStarting(false);
    }
  };

  const setField = (field: keyof AdvancedFields, value: string) => {
    setAdvanced((a) => ({ ...a, [field]: value }));
    if (invalid?.field === field) setInvalid(null);
  };

  return (
    <GlassCard title="New run" icon={ClipboardCheck}>
      {benchmarks.length === 0 ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-5">
          <BenchmarkTiles
            entries={benchmarks}
            value={benchmark}
            onChange={(id) => {
              setBenchmark(id);
              setSize(null);
            }}
          />
          {entry?.dataset === 'token-required' && <TokenHelp entry={entry} />}

          <div className="flex flex-wrap gap-x-8 gap-y-4">
            <Choice
              label="Questions"
              options={(entry?.sizes ?? []).map((n, i, all) => ({
                value: n,
                label: i === all.length - 1 ? `All ${formatInt(n)}` : formatInt(n),
              }))}
              value={chosenSize}
              onChange={setSize}
            />
            <Choice
              label="Samples per question"
              options={SAMPLES.map((n) => ({ value: n, label: String(n) }))}
              value={samples}
              onChange={setSamples}
            />
          </div>

          <Advanced benchmark={benchmark} fields={advanced} invalid={invalid} onChange={setField} />

          <div className="flex flex-col gap-3 border-t border-border pt-4">
            <ServerLine />
            {/* Read from the last runs: asked again when one ends. */}
            <Estimate
              key={live === null ? 'idle' : 'running'}
              benchmark={benchmark}
              size={chosenSize}
              samples={samples}
              enabled={measurable}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => void start()} disabled={blocker !== null || starting}>
                <Play /> Start run
              </Button>
              {blocker !== null && <Blocker toServer={!measurable}>{blocker}</Blocker>}
            </div>
          </div>
        </div>
      )}
    </GlassCard>
  );
}

/** The benchmarks as two tiles, one native radio each: Tab enters the group, the arrows switch. */
function BenchmarkTiles(props: {
  entries: ReadonlyArray<QualityBenchmarkEntry>;
  value: QualityBenchmark;
  onChange: (id: QualityBenchmark) => void;
}) {
  const group = useId();
  return (
    <div
      role="radiogroup"
      aria-label="Benchmark"
      id="quality-benchmark"
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      {props.entries.map((e) => {
        const active = e.id === props.value;
        return (
          <label
            key={e.id}
            className={cn(
              'flex cursor-pointer flex-col gap-1 rounded-xl border px-3.5 py-3 transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
              active ? 'border-primary/50 bg-accent text-accent-foreground' : 'border-border bg-well hover:bg-muted',
            )}
          >
            <input
              type="radio"
              name={group}
              className="sr-only"
              checked={active}
              onChange={() => props.onChange(e.id)}
            />
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold">{e.label}</span>
              <span
                className={cn(
                  'text-[0.7rem]',
                  e.dataset === 'token-required' ? 'text-tone-amber' : 'text-muted-foreground',
                )}
              >
                {DATASET[e.dataset]}
              </span>
            </span>
            <span className="text-xs text-muted-foreground">{ABOUT[e.id]}</span>
          </label>
        );
      })}
    </div>
  );
}

/** What to do for a gated dataset without a token, with the page where its terms are accepted. */
function TokenHelp({ entry }: { entry: QualityBenchmarkEntry }) {
  const source = QUALITY_CATALOGUE[entry.id].source;
  return (
    <p className="rounded-lg border border-tone-amber/30 bg-tone-amber/10 px-3 py-2 text-xs leading-5">
      {entry.label} needs a Hugging Face token. Accept the dataset’s terms on{' '}
      {/* The official site whatever HF_ENDPOINT is: a mirror has no account to accept the terms with. */}
      <a
        href={`https://huggingface.co/datasets/${source}`}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-0.5 font-medium underline underline-offset-2"
      >
        its page <ExternalLink className="size-3" />
      </a>
      , then set <code>HF_TOKEN</code> or run <code>hf auth login</code>.
    </p>
  );
}

/** A row of options, one native radio each. */
function Choice<V extends number>(props: {
  label: string;
  options: ReadonlyArray<{ value: V; label: string }>;
  value: V;
  onChange: (v: V) => void;
}) {
  const group = useId();
  return (
    <div className="flex flex-col gap-2">
      <span id={`${group}-label`} className="text-xs text-muted-foreground">
        {props.label}
      </span>
      <div role="radiogroup" aria-labelledby={`${group}-label`} className="flex flex-wrap gap-1.5">
        {props.options.map((o) => {
          const active = o.value === props.value;
          return (
            <label
              key={o.value}
              className={cn(
                'cursor-pointer rounded-lg border px-3 py-1 num text-sm transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
                active
                  ? 'border-primary/50 bg-accent font-medium text-accent-foreground'
                  : 'border-border bg-well text-muted-foreground hover:bg-muted',
              )}
            >
              <input
                type="radio"
                name={group}
                className="sr-only"
                checked={active}
                onChange={() => props.onChange(o.value)}
              />
              {o.label}
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** Concurrency and sampling, collapsed: an empty field leaves the server's value, shown as its placeholder. */
function Advanced(props: {
  benchmark: QualityBenchmark;
  fields: AdvancedFields;
  invalid: { field: keyof AdvancedFields; error: string } | null;
  onChange: (field: keyof AdvancedFields, value: string) => void;
}) {
  const [open, setOpen] = useState(props.invalid !== null);
  const serverProps = useServerProps();
  const slots = serverProps?.total_slots;
  const temperature = serverProps?.default_generation_settings?.params?.temperature;
  // A setting rejected while the section is closed opens it, so its error shows.
  if (props.invalid !== null && !open) setOpen(true);
  const id = useId();
  const field = (name: keyof AdvancedFields, label: string, placeholder: string, inputMode: 'numeric' | 'decimal') => {
    const error = props.invalid?.field === name ? props.invalid.error : null;
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-${name}`}>{label}</Label>
        <Input
          id={`${id}-${name}`}
          inputMode={inputMode}
          value={props.fields[name]}
          placeholder={placeholder}
          onChange={(e) => props.onChange(name, e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-${name}-error` : undefined}
        />
        {error && (
          <p id={`${id}-${name}-error`} className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  };
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
        <ChevronRight className={cn('transition-transform', open && 'rotate-90')} />
        Advanced
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-4">
          {field('concurrency', 'Concurrency', slots === undefined ? 'Server’s slots' : `${slots} (slots)`, 'numeric')}
          {field('maxTokens', 'Max tokens', formatInt(QUALITY_CATALOGUE[props.benchmark].maxTokens), 'numeric')}
          {field(
            'temperature',
            'Temperature',
            typeof temperature === 'number' ? `${temperature} (server)` : 'Server’s',
            'decimal',
          )}
          {field('seed', 'Seed', 'Server’s', 'numeric')}
        </div>
        <p className="pt-2 text-xs text-muted-foreground">
          Empty fields keep the server’s values. Max tokens is capped by the context of a slot.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What the run will ask: the model, the profile and its slots, from the server the app follows. */
function ServerLine() {
  const state = useServer((s) => s.view?.state);
  const serverProps = useServerProps();
  if (!servesRequests(state) || state.kind === 'external') return null;
  const model = serverProps?.model_path;
  const slots = serverProps?.total_slots;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
      <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
      Asks
      <span className="font-mono text-foreground">{model ? stem(model) : 'the loaded model'}</span>
      <span>
        · profile {state.profile}
        {slots !== undefined && ` · ${slots} ${plural(slots, 'slot')}`}
      </span>
    </p>
  );
}

/** The requests and the time the run should take, asked again a moment after each change. */
function Estimate(props: { benchmark: QualityBenchmark; size: number; samples: QualitySamples; enabled: boolean }) {
  const [estimate, setEstimate] = useState<QualityEstimate | null>(null);
  const { benchmark, size, samples, enabled } = props;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const timer = setTimeout(() => {
      call((api) => api.quality.estimate({ query: { benchmark, size, samples } })).then(
        (e) => live && setEstimate(e),
        // No estimate is not an error worth a toast: the line stays empty.
        () => live && setEstimate(null),
      );
    }, ESTIMATE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [benchmark, size, samples, enabled]);
  if (!enabled || estimate === null) return null;
  return <p className="num text-sm text-muted-foreground">{estimateText(estimate)}</p>;
}

/** Why Start is off; without a server to measure, the way to start one. */
function Blocker({ toServer, children }: { toServer: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-sm text-muted-foreground">
      {children}
      {toServer && (
        <Button variant="link" size="sm" className="h-auto p-0" nativeButton={false} render={<Link to="/server" />}>
          <Server /> Server
        </Button>
      )}
    </span>
  );
}
