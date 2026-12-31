import { type BenchParams, type Estimate, FIELD_ORDER, paramFlag } from '@llama-webui/shared';
import { Gauge, Lock, Pencil, TriangleAlert, UserPlus, Wand2, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { GlassCard } from '@/components/glass/GlassCard';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { flagNames, useFlags } from '@/lib/flags';
import { formatBps, formatBytes } from '@/lib/format';
import { useTuning } from '@/lib/tuning';
import { benchFromEstimate, PIN_OF_ROW, type PinKey, parsePin, pinValue, profileFromEstimate } from './actions';
import { MemoryBars } from './MemoryBars';

/** Generation throughput used to quantify the disk reads of a model that overflows RAM. */
const REF_TPS = 10;

/** The recommended configuration, flag by flag, with its memory budgets; each value can be pinned. */
const isParam = (key: string): key is keyof BenchParams => FIELD_ORDER.some((k) => k === key);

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
                void profileFromEstimate(estimate, flagNames(catalog)).then((p) => {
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
                  {paramFlag(k)} {pinValue(v)}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="size-4"
                    onClick={() => useTuning.getState().unpin(k)}
                    aria-label={`Unpin ${paramFlag(k)}`}
                  >
                    <X />
                  </Button>
                </Badge>
              ))}
            </div>
          )}
          {!estimate.ok && (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertTitle>Does not fit</AlertTitle>
              <AlertDescription>{estimate.reason}</AlertDescription>
            </Alert>
          )}
          {estimate.moeCache !== null && <MoeCacheSwitch checked={estimate.moeCache} />}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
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

/** Who places the experts that do not fit on the cards: llama-server (its MoE cache) or `-ncmoe`. */
function MoeCacheSwitch({ checked }: { checked: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <Switch
        id="tuning-moe-cache"
        checked={checked}
        onCheckedChange={(on) => useTuning.getState().setMoeCache(on)}
        aria-describedby="tuning-moe-cache-hint"
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor="tuning-moe-cache">
          <span>
            Cache the experts on the cards (<span className="font-mono">--moe-cache-fit</span>)
          </span>
        </Label>
        <p id="tuning-moe-cache-hint" className="text-xs text-muted-foreground">
          Faster when the RAM can lock every expert, which other programs then cannot use; slower when it cannot.
          llama-bench cannot measure it: the benchmark runs on llama-server, and sweeps use{' '}
          <span className="font-mono">-ncmoe</span>.
        </p>
      </div>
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
            aria-label={`Value for ${pin === 'ub' ? '-ub' : flag}`}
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
