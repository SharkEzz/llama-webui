import type { BenchParams, Estimate } from '@llama-webui/shared';
import { Gauge, ListChecks, Lock, Pencil, TriangleAlert, UserPlus, Wand2, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { GlassCard } from '@/components/glass/GlassCard';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useFlags } from '@/lib/flags';
import { formatBps, formatBytes } from '@/lib/format';
import { applyEmits, emitText } from '@/lib/presetEmits';
import { presetName, usePresets } from '@/lib/presets';
import { useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';
import {
  benchFromEstimate,
  flagNames,
  PIN_LABEL,
  PIN_OF_ROW,
  type PinKey,
  parsePin,
  pinValue,
  profileFromEstimate,
} from './actions';
import { MemoryBars } from './MemoryBars';
import { PresetChanges } from './PresetChanges';

/** Generation throughput used to quantify the disk reads of a model that overflows RAM. */
const REF_TPS = 10;

/** The recommended configuration, flag by flag, with its memory budgets; each value can be pinned. */
const isParam = (key: string): key is keyof BenchParams => Object.hasOwn(PIN_LABEL, key);

export function RecommendationCard() {
  const modelPath = useTuning((s) => s.modelPath);
  const estimate = useTuning((s) => s.estimate);
  const estimating = useTuning((s) => s.estimating);
  const error = useTuning((s) => s.estimateError);
  const pinned = useTuning((s) => s.pinned);
  const hw = useTuning((s) => s.hardware);
  const diskSpeed = useTuning((s) => s.diskSpeed);
  const navigate = useNavigate();
  const { catalog } = useFlags();
  const name = usePresets((s) => presetName(s.presets, estimate?.preset ?? ''));
  const names = Object.fromEntries((hw?.devices ?? []).map((d) => [d.id, d.name]));
  // Every key of `pinned` is a flag: the guard only gives it its type
  const pins = Object.entries(pinned).flatMap(([k, v]) => (isParam(k) ? [{ k, v }] : []));

  return (
    <GlassCard
      title="Recommendation (estimate)"
      icon={Wand2}
      actions={
        estimate?.ok && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                benchFromEstimate(estimate, flagNames(catalog));
                void navigate('/bench');
              }}
            >
              <Gauge /> Run a benchmark
            </Button>
            <Button
              size="sm"
              onClick={() =>
                void profileFromEstimate(estimate, { presetName: name, namesOf: flagNames(catalog) }).then((p) => {
                  if (p) void navigate(`/profiles?id=${p.id}`);
                })
              }
            >
              <UserPlus /> Create profile
            </Button>
          </>
        )
      }
    >
      {!modelPath ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          Pick a model or a profile: the recommendation shows up here.
        </p>
      ) : error ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>Estimate failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : !estimate ? (
        <Skeleton className="h-72" />
      ) : (
        <div className="flex flex-col gap-5" aria-busy={estimating}>
          {pins.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Pinned:</span>
              {pins.map(({ k, v }) => (
                <Badge key={k} variant="secondary" className="gap-1 pr-0.5 font-mono">
                  {PIN_LABEL[k]} {pinValue(v)}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="size-4"
                    onClick={() => useTuning.getState().unpin(k)}
                    aria-label={`Unpin ${PIN_LABEL[k]}`}
                  >
                    <X />
                  </Button>
                </Badge>
              ))}
            </div>
          )}
          <FromPreset estimate={estimate} pinned={pinned} presetName={name} />
          {!estimate.ok && (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertTitle>Does not fit</AlertTitle>
              <AlertDescription>{estimate.reason}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            {estimate.ok ? (
              <RowsTable estimate={estimate} pinned={pinned} />
            ) : (
              <code className="self-start rounded-md bg-well p-3 font-mono text-xs break-all inset-shadow-well">
                {estimate.serverArgs.join(' ')}
              </code>
            )}
            <div className="flex flex-col gap-4">
              <MemoryBars fit={estimate.fit} names={names} ramTotalBytes={hw?.ramTotalBytes ?? 0} />
              {estimate.ramOverflowBytes > 0 && (
                <p className="text-sm text-muted-foreground">
                  Overflow of <span className="num text-foreground">{formatBytes(estimate.ramOverflowBytes)}</span>: at{' '}
                  {REF_TPS} t/s, NVMe reads ≈{' '}
                  <span className="num text-foreground">{formatBps(estimate.diskReadBytesPerToken * REF_TPS)}</span>
                  {diskSpeed && diskSpeed.path === modelPath ? (
                    <>
                      {' '}
                      (measured: <span className="num text-foreground">{formatBps(diskSpeed.bytesPerSec)}</span>)
                    </>
                  ) : (
                    ' (disk bandwidth: System page, “Measure disk”)'
                  )}
                  .
                </p>
              )}
            </div>
          </div>
          {estimate.warnings.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {estimate.warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 text-sm">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Warning" />
                  {w}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </GlassCard>
  );
}

/**
 * What the preset sets beside its objective: its pins (not those the user pinned over), then its flags and variables
 * as they apply to the page's, with the dialog that chooses them.
 */
function FromPreset({
  estimate,
  pinned,
  presetName: name,
}: {
  estimate: Estimate;
  pinned: Partial<BenchParams>;
  presetName: string;
}) {
  const [open, setOpen] = useState(false);
  const serverArgs = useTuning((s) => s.serverArgs);
  const env = useTuning((s) => s.env);
  const choices = useTuning((s) => s.emitChoices);
  const { catalog } = useFlags();
  const { lines } = applyEmits({ emits: estimate.emits, serverArgs, env, choices, namesOf: flagNames(catalog) });
  const pins = Object.entries(estimate.emits.pins).flatMap(([k, v]) =>
    isParam(k) && !(k in pinned) ? [{ k, v }] : [],
  );
  if (pins.length === 0 && lines.length === 0) return null;
  const count = (status: (typeof lines)[number]['status']) => lines.filter((l) => l.status === status).length;
  const counts = [
    { n: count('replaced'), label: 'replaced by yours' },
    { n: count('left-out'), label: 'left out' },
    { n: count('forced'), label: 'forced' },
  ].filter((c) => c.n > 0);
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">From the preset</span>
        {counts.length > 0 && (
          <span className="text-xs text-muted-foreground">{counts.map((c) => `${c.n} ${c.label}`).join(' · ')}</span>
        )}
        {lines.length > 0 && (
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setOpen(true)}>
            <ListChecks /> Review changes…
          </Button>
        )}
      </div>
      {pins.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Pins:</span>
          {pins.map(({ k, v }) => (
            <Badge key={k} variant="outline" className="font-mono">
              {PIN_LABEL[k]} {pinValue(v)}
            </Badge>
          ))}
        </div>
      )}
      {lines.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {lines.map((l) => (
            <Badge
              key={`${l.kind} ${l.name}`}
              variant="secondary"
              title={l.yours === null ? undefined : `Yours: ${l.yours}`}
              className={cn(
                'font-mono',
                (l.status === 'replaced' || l.status === 'left-out') && 'text-muted-foreground line-through',
              )}
            >
              {emitText(l)}
            </Badge>
          ))}
        </div>
      )}
      <PresetChanges open={open} onOpenChange={setOpen} presetName={name} lines={lines} />
    </div>
  );
}

function RowsTable({ estimate, pinned }: { estimate: Estimate; pinned: Partial<BenchParams> }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Flag</TableHead>
          <TableHead>Value</TableHead>
          <TableHead>Why</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {estimate.rows.map((r) => {
          const key = PIN_OF_ROW[r.flag];
          const isPinned = key !== undefined && pinKeys(key).some((k) => k in pinned);
          return (
            <TableRow key={r.flag}>
              <TableCell className="font-mono text-xs whitespace-nowrap">{r.flag}</TableCell>
              <TableCell className="font-mono text-xs">
                <span className="flex items-center gap-1">
                  {r.value || '—'}
                  {isPinned && <Lock className="size-3 text-muted-foreground" aria-label="pinned" />}
                  {key && <PinEditor pin={key} flag={r.flag} initial={r.value.split(' / ').at(-1) ?? r.value} />}
                </span>
              </TableCell>
              <TableCell className="text-xs whitespace-normal text-muted-foreground">{r.why}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

const pinKeys = (k: PinKey): (keyof BenchParams)[] => (k === 'kv' ? ['ctk', 'ctv'] : [k]);

function PinEditor({ pin, flag, initial }: { pin: PinKey; flag: string; initial: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const patch = parsePin(pin, text);
    if (typeof patch === 'string') {
      setError(patch);
      return;
    }
    useTuning.getState().pin(patch);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setText(initial);
          setError(null);
        }
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`Pin ${flag}`} />}>
        <Pencil />
      </PopoverTrigger>
      <PopoverContent className="w-64">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <span className="text-sm font-medium">
            Pin <span className="font-mono">{pin === 'ub' ? '-ub' : flag}</span>
          </span>
          <Input
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            className="font-mono"
            aria-invalid={error ? true : undefined}
          />
          {error && <span className="text-xs text-destructive">{error}</span>}
          <span className="text-xs text-muted-foreground">
            The estimator looks for the best placement with this value.
          </span>
          <Button type="submit" size="sm">
            Pin
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
