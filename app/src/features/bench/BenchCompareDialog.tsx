import { type BenchParams, type BenchRun, benchArgs, paramFlag, serverArgs } from '@llama-webui/shared';
import { TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { KIND_LABEL } from '@/lib/bench';
import { formatShortDate } from '@/lib/format';
import { stem } from '@/lib/stem';
import { cn } from '@/lib/utils';
import { BenchBars } from './BenchBars';
import { formatAccept, formatMeasure, formatMib } from './format';

/** The parameters in the order of the table: the tensor overrides, which can be long, after the short values. */
const PARAM_ROWS: readonly (keyof BenchParams)[] = [
  'ngl',
  'ncmoe',
  'dev',
  'ts',
  'sm',
  'fa',
  'ctk',
  'ctv',
  'ot',
  't',
  'b',
  'ub',
];

/** A flag's value in the run's tool syntax (“default” when absent). */
function paramText(run: BenchRun, key: keyof BenchParams): string {
  const one = { [key]: run.spec.params[key] } as BenchParams;
  const args = run.kind === 'bench' ? benchArgs(one) : serverArgs(one);
  return args[1] ?? 'default';
}

/** Side-by-side comparison of 2 to 4 runs: flags (differences highlighted), throughput, VRAM, hardware, then pp/tg bars. */
export function BenchCompareDialog({
  runs,
  open,
  onOpenChange,
}: {
  runs: BenchRun[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const mixed = new Set(runs.map((r) => r.kind)).size > 1;
  const hw = (r: BenchRun) => JSON.stringify({ cpu: r.hardware.cpu, gpus: r.hardware.gpus.map((g) => g.name) });
  const otherHardware = new Set(runs.map(hw)).size > 1;
  const gpus = [...new Map(runs.flatMap((r) => r.vramPeak.map((v) => [v.key, v.name] as const))).entries()];
  // Two identical cards: numbered, in the order the runs name them.
  const gpuRows = gpus.map(([key, name], i) => {
    const same = gpus.filter(([, other]) => other === name).length > 1;
    const rank = gpus.slice(0, i + 1).filter(([, other]) => other === name).length;
    return { key, label: `VRAM ${name}${same ? ` #${rank}` : ''}` };
  });
  const file = (path: string | null) => (path === null || path === '' ? '—' : stem(path));
  const env = (r: BenchRun) =>
    Object.entries(r.spec.env)
      .map(([k, v]) => `${k}=${v}`)
      .toSorted()
      .join(' ');

  const row = (label: string, values: string[], highlight = true) => {
    const differs = highlight && new Set(values).size > 1;
    return (
      <TableRow key={label}>
        <TableHead className="font-mono text-xs">{label}</TableHead>
        {values.map((v, i) => (
          <TableCell
            key={runs[i]!.id}
            className={cn(
              'max-w-56 truncate font-mono text-xs',
              differs && 'bg-accent font-medium text-accent-foreground',
            )}
            title={v}
          >
            {v}
          </TableCell>
        ))}
      </TableRow>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Comparing {runs.length} runs</DialogTitle>
          <DialogDescription>Values that differ between runs are highlighted.</DialogDescription>
        </DialogHeader>
        {mixed && (
          <Alert>
            <TriangleAlert />
            <AlertDescription>
              llama-bench and server runs are not directly comparable: llama-bench does not measure speculative decoding
              (MTP, draft) or the profile’s context.
            </AlertDescription>
          </Alert>
        )}
        {otherHardware && (
          <Alert>
            <TriangleAlert />
            <AlertDescription>These runs used different hardware (CPU or GPU).</AlertDescription>
          </Alert>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              {runs.map((r) => (
                <TableHead key={r.id} className="num">
                  #{r.id} · {formatShortDate(r.createdAt)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {row(
              'Tool',
              runs.map((r) => KIND_LABEL[r.kind]),
            )}
            {row(
              'Model',
              runs.map((r) => stem(r.spec.modelPath)),
            )}
            {row(
              'Projector',
              runs.map((r) => file(r.spec.mmprojPath)),
            )}
            {row(
              'Draft model',
              runs.map((r) => file(r.spec.draftPath)),
            )}
            {row(
              'Speculative types',
              runs.map((r) => r.spec.specType || '—'),
            )}
            {PARAM_ROWS.map((key) =>
              row(
                paramFlag(key),
                runs.map((r) => paramText(r, key)),
              ),
            )}
            {row(
              'Other flags',
              runs.map((r) => (r.kind === 'server' ? r.spec.serverArgs.join(' ') || '—' : 'ignored')),
            )}
            {row(
              'llama-bench flags',
              runs.map((r) => (r.kind === 'bench' ? r.spec.benchArgs.join(' ') || '—' : 'ignored')),
            )}
            {row(
              'Variables',
              runs.map((r) => env(r) || '—'),
            )}
            {row(
              '-p / -n / -r',
              runs.map((r) => `${r.spec.p} / ${r.spec.n} / ${r.spec.r}`),
            )}
            {row(
              'Prompt',
              runs.map((r) => formatMeasure(r.pp)),
              false,
            )}
            {row(
              'Generation',
              runs.map((r) => formatMeasure(r.tg)),
              false,
            )}
            {row(
              'Draft accepted',
              runs.map((r) => formatAccept(r.draftAcceptPct)),
              false,
            )}
            {gpuRows.map(({ key, label }) =>
              row(
                label,
                runs.map((r) => {
                  const v = r.vramPeak.find((x) => x.key === key);
                  return v ? formatMib(v.mib) : '—';
                }),
                false,
              ),
            )}
            {row(
              'Build',
              runs.map((r) => r.hardware.build ?? '—'),
            )}
            {row(
              'CPU',
              runs.map((r) => r.hardware.cpu || '—'),
            )}
          </TableBody>
        </Table>
        <BenchBars runs={runs} />
      </DialogContent>
    </Dialog>
  );
}
