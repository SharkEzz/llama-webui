import {
  type BenchDevice,
  CACHE_TYPES,
  FLASH_ATTN,
  gpuDevices,
  SPLIT_MODES,
  serverArgs,
  SWEEP_NAME_MAX,
} from '@llama-webui/shared';
import { Plus, Sparkles, Waypoints, X } from 'lucide-react';
import { useState } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toggleDevice } from '@/features/bench/benchFormLook';
import { isField, nearbyNcmoe, otSuggestions, parseOverrides, useTuning } from '@/lib/tuning';
import { useDraft } from '@/lib/useDraft';
import { cn } from '@/lib/utils';
import { parsePin } from './actions';
import { PlanTable } from './PlanTable';

const show = (v: unknown) => (Array.isArray(v) ? v.join(',') : String(v));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const int = (t: string) => (/^\d+$/.test(t.trim()) ? Number(t.trim()) : null);
/** The parser of a field: its number, or what is expected when the server would refuse it. */
const whole = (key: 'ncmoe' | 't' | 'b' | 'ub', expected: string) => (t: string) => {
  const n = int(t);
  return isField[key](n) ? n : expected;
};

/** The search space: one row per flag, each added value multiplies the configurations. */
export function SpaceEditor() {
  const space = useTuning((s) => s.space);
  const base = useTuning((s) => s.base);
  const estimate = useTuning((s) => s.estimate);
  const hw = useTuning((s) => s.hardware);
  const modelPath = useTuning((s) => s.modelPath);
  const run = useTuning((s) => s.run);
  const includeUnfit = useTuning((s) => s.includeUnfit);
  const setSpace = useTuning((s) => s.setSpace);
  const setBase = useTuning((s) => s.setBase);
  const setRun = useTuning((s) => s.setRun);
  const setIncludeUnfit = useTuning((s) => s.setIncludeUnfit);
  const gpus = gpuDevices(hw?.devices ?? []);
  const baseArgs = serverArgs(base);
  const ncmoe = estimate?.params.ncmoe ?? 0;
  const around = nearbyNcmoe(ncmoe, estimate?.layers ?? Number.POSITIVE_INFINITY);

  return (
    <GlassCard
      title="Search space"
      icon={Waypoints}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!estimate?.ok}
          onClick={() => useTuning.getState().suggestSpace()}
        >
          <Sparkles /> Start from the recommendation
        </Button>
      }
    >
      {!modelPath ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Pick a model to build a sweep.</p>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Base:</span>
            {baseArgs.length === 0 ? (
              <span className="text-muted-foreground">no flags (llama-bench defaults)</span>
            ) : (
              <>
                <code className="rounded-md bg-well px-2 py-1 font-mono text-xs inset-shadow-well">
                  {baseArgs.join(' ')}
                </code>
                <Button variant="ghost" size="xs" onClick={() => setBase({})}>
                  Clear
                </Button>
              </>
            )}
            <span className="w-full text-xs text-muted-foreground">
              Each value in a row overrides the base’s; an empty row has no effect.
            </span>
          </div>

          <div className="flex flex-col divide-y">
            <ValuesRow
              flag="-ngl"
              values={space.ngl ?? []}
              onChange={(ngl) => setSpace({ ngl })}
              parse={(t) => {
                const pin = parsePin('ngl', t);
                return typeof pin === 'string' ? pin : (pin.ngl ?? t);
              }}
              suggestions={['all']}
            />
            <ValuesRow
              flag="-ncmoe"
              values={space.ncmoe ?? []}
              onChange={(v) => setSpace({ ncmoe: v })}
              parse={whole('ncmoe', 'an integer from 0 to 9999')}
              suggestions={around}
              hint={ncmoe > 0 ? `around the estimate (${ncmoe})` : undefined}
            />
            <DevRow gpus={gpus} values={space.dev ?? []} onChange={(dev) => setSpace({ dev })} />
            <ValuesRow
              flag="-ts"
              values={space.ts ?? []}
              onChange={(ts) => setSpace({ ts })}
              parse={(t) => {
                const pin = parsePin('ts', t);
                return typeof pin === 'string' ? pin : (pin.ts ?? []);
              }}
              hint="applied to -dev sets of the same length"
            />
            <ValuesRow
              flag="-ot"
              values={space.ot ?? []}
              onChange={(ot) => setSpace({ ot })}
              parse={parseOverrides}
              suggestions={otSuggestions(hw?.devices ?? []).map((o) => [o])}
              mono
              wide
            />
            <ToggleRow flag="-fa" options={FLASH_ATTN} values={space.fa ?? []} onChange={(fa) => setSpace({ fa })} />
            <ToggleRow
              flag="-ctk"
              options={CACHE_TYPES}
              values={space.ctk ?? []}
              onChange={(ctk) => setSpace({ ctk })}
            />
            <ToggleRow
              flag="-ctv"
              options={CACHE_TYPES}
              values={space.ctv ?? []}
              onChange={(ctv) => setSpace({ ctv })}
            />
            <ToggleRow flag="-sm" options={SPLIT_MODES} values={space.sm ?? []} onChange={(sm) => setSpace({ sm })} />
            <ValuesRow
              flag="-ub"
              values={space.ub ?? []}
              onChange={(ub) => setSpace({ ub })}
              parse={whole('ub', 'an integer from 1')}
              suggestions={[256, 512, 1024, 2048]}
            />
            <ValuesRow
              flag="-b"
              values={space.b ?? []}
              onChange={(b) => setSpace({ b })}
              parse={whole('b', 'an integer from 1')}
              suggestions={[512, 2048, 4096]}
            />
            <ValuesRow
              flag="-t"
              values={space.t ?? []}
              onChange={(t) => setSpace({ t })}
              parse={whole('t', 'an integer from 1 to 1024')}
              suggestions={
                hw ? [...new Set([hw.cpu.performanceCores, hw.cpu.physicalCores, hw.cpu.logicalThreads])] : []
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
            <Field label="Sweep name" id="sweep-name">
              <Input
                id="sweep-name"
                value={run.name}
                placeholder="automatic: model · preset · date"
                maxLength={SWEEP_NAME_MAX}
                onChange={(e) => setRun({ name: e.target.value })}
              />
            </Field>
            <NumField label="p (prompt)" value={run.p} onChange={(p) => setRun({ p })} />
            <NumField label="n (generation)" value={run.n} onChange={(n) => setRun({ n })} />
            <NumField
              label="r (repetitions)"
              value={run.r}
              onChange={(r) => setRun({ r })}
              hint="r ≥ 3 for the standard deviation to be meaningful"
            />
          </div>
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox checked={includeUnfit} onCheckedChange={(v) => setIncludeUnfit(v)} />
            Include configurations that do not fit (they will most likely end in “Out of memory”)
          </Label>

          <PlanTable />
        </div>
      )}
    </GlassCard>
  );
}

function Row({ flag, hint, children }: { flag: string; hint?: string | undefined; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 py-2.5 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <div className="flex flex-col">
        <span className="pt-1 font-mono text-sm">{flag}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function Chip({ label, onRemove, mono }: { label: string; onRemove: () => void; mono?: boolean | undefined }) {
  return (
    <Badge variant="secondary" className={cn('max-w-full gap-1 pr-0.5', mono && 'font-mono')}>
      <span className="truncate">{label}</span>
      <Button variant="ghost" size="icon-xs" className="size-4" onClick={onRemove} aria-label={`Remove ${label}`}>
        <X />
      </Button>
    </Badge>
  );
}

function Suggestion({ label, onClick, mono }: { label: string; onClick: () => void; mono?: boolean | undefined }) {
  return (
    <Button variant="ghost" size="xs" className={cn('text-muted-foreground', mono && 'font-mono')} onClick={onClick}>
      <Plus /> {label}
    </Button>
  );
}

function ValuesRow<T>(props: {
  flag: string;
  values: ReadonlyArray<T>;
  onChange: (v: ReadonlyArray<T>) => void;
  parse: (text: string) => T | string;
  suggestions?: ReadonlyArray<T>;
  hint?: string | undefined;
  mono?: boolean | undefined;
  wide?: boolean;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = (v: T) => {
    if (!props.values.some((x) => same(x, v))) props.onChange([...props.values, v]);
  };
  // `parse` answers a value or an error message; a string is a message, except the "all" of -ngl
  const isError = (v: T | string): v is string => typeof v === 'string' && !(props.flag === '-ngl' && v === 'all');
  const submit = () => {
    if (!text.trim()) return;
    const v = props.parse(text);
    if (isError(v)) {
      setError(v);
      return;
    }
    add(v);
    setText('');
  };
  return (
    <Row flag={props.flag} hint={props.hint}>
      {props.values.map((v) => (
        <Chip
          key={show(v)}
          label={show(v)}
          mono={props.mono}
          onRemove={() => props.onChange(props.values.filter((x) => !same(x, v)))}
        />
      ))}
      <Input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          // An Enter that ends an IME composition picks the text, it does not add the value
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        onBlur={submit}
        placeholder="add…"
        aria-label={`Add a value to ${props.flag}`}
        aria-invalid={error ? true : undefined}
        className={cn('h-7 font-mono text-xs', props.wide ? 'w-56' : 'w-24')}
      />
      {props.suggestions
        ?.filter((s) => !props.values.some((x) => same(x, s)))
        .map((s) => (
          <Suggestion key={show(s)} label={show(s)} mono={props.mono} onClick={() => add(s)} />
        ))}
      {error && <span className="w-full text-xs text-destructive">{error}</span>}
    </Row>
  );
}

function ToggleRow<T extends string>({
  flag,
  options,
  values,
  onChange,
}: {
  flag: string;
  options: readonly T[];
  values: ReadonlyArray<T>;
  onChange: (v: ReadonlyArray<T>) => void;
}) {
  return (
    <Row flag={flag}>
      {options.map((o) => {
        const on = values.includes(o);
        return (
          <Button
            key={o}
            size="xs"
            variant={on ? 'secondary' : 'ghost'}
            aria-pressed={on}
            className={cn('font-mono', !on && 'text-muted-foreground')}
            onClick={() => onChange(on ? values.filter((x) => x !== o) : [...values, o])}
          >
            {o}
          </Button>
        );
      })}
    </Row>
  );
}

function DevRow({
  gpus,
  values,
  onChange,
}: {
  gpus: ReadonlyArray<BenchDevice>;
  values: ReadonlyArray<ReadonlyArray<string>>;
  onChange: (v: ReadonlyArray<ReadonlyArray<string>>) => void;
}) {
  const [draft, setDraft] = useState<string[]>([]);
  const add = (...sets: string[][]) => {
    const next = [...values];
    for (const s of sets) if (s.length > 0 && !next.some((x) => same(x, s))) next.push(s);
    onChange(next);
  };
  const cuda = gpus.filter((d) => d.backend === 'CUDA').map((d) => d.id);
  return (
    <Row flag="-dev" hint="one device set per configuration">
      {values.map((v) => (
        <Chip key={v.join()} label={v.join(',')} mono onRemove={() => onChange(values.filter((x) => !same(x, v)))} />
      ))}
      <div className="flex w-full flex-wrap items-center gap-3 pt-1">
        {gpus.map((d) => (
          <Label key={d.id} className="flex items-center gap-1.5 font-mono text-xs font-normal">
            <Checkbox checked={draft.includes(d.id)} onCheckedChange={(c) => setDraft(toggleDevice(draft, d.id, c))} />
            {d.id}
          </Label>
        ))}
        <Button
          size="xs"
          variant="outline"
          disabled={draft.length === 0}
          onClick={() => {
            add(draft);
            setDraft([]);
          }}
        >
          <Plus /> Add this set
        </Button>
        <Suggestion label="each card alone" onClick={() => add(...gpus.map((d) => [d.id]))} />
        {cuda.length >= 2 && <Suggestion label="all CUDA" onClick={() => add(cuda)} />}
        {gpus.length >= 2 && <Suggestion label="all" onClick={() => add(gpus.map((d) => d.id))} />}
      </div>
    </Row>
  );
}

function Field({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

function NumField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: string;
}) {
  const id = `sweep-${label.split(' ')[0]}`;
  // What is typed: the field can be emptied, the last number stays the sweep's and comes back when it is left.
  const [text, setText] = useDraft(String(value));
  return (
    <Field label={label} id={id} hint={hint}>
      <Input
        id={id}
        type="number"
        min={1}
        value={text}
        className="num"
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value !== '') onChange(Number(e.target.value));
        }}
        onBlur={() => setText(String(value))}
      />
    </Field>
  );
}
