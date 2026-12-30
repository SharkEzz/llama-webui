import { MiB, MEMORY_KIND_LABEL, type MemoryGroup, type MemoryMap, type MemoryTensor } from '@llama-webui/shared';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { errorMessage } from '@/lib/api';
import { formatBytes, formatInt, formatPct, num, plural } from '@/lib/format';
import { readTensors } from '@/lib/memoryMap';
import { cn } from '@/lib/utils';
import { backgroundOf, lookOf } from './kinds';
import { SECTION_LABEL, tensorRuns } from './layout';
import { deviceName, layerTitle, SECTION_TEXT, type Selection } from './names';
import { useWidth } from './useWidth';

interface LayerPanelProps {
  map: MemoryMap;
  selection: Selection;
  /** What is typed in the search field: a tensor whose name holds it stands out. */
  search: string;
  onSelect: (selection: Selection | null) => void;
}

/** The details of what is selected on the map: a layer with its tensors, or a buffer llama-server gives as a total. */
export function LayerPanel({ map, selection, search, onSelect }: LayerPanelProps) {
  const title =
    selection.kind === 'layer'
      ? layerTitle(selection.layer)
      : `${SECTION_LABEL[selection.section]}, ${deviceName(selection.device)}`;
  return (
    <GlassCard
      title={title}
      contentClassName="flex flex-col gap-4"
      actions={
        <Button variant="ghost" size="icon-sm" aria-label="Close the details" onClick={() => onSelect(null)}>
          <X aria-hidden="true" />
        </Button>
      }
    >
      {selection.kind === 'section' ? (
        <p className="text-sm text-muted-foreground">{SECTION_TEXT[selection.section]}</p>
      ) : (
        <>
          {selection.among.length > 1 && (
            <fieldset aria-label="Layers of this block" className="flex min-w-0 flex-wrap gap-1.5">
              {selection.among.map((layer) => (
                <Button
                  key={layer}
                  variant={layer === selection.layer ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={layer === selection.layer}
                  onClick={() => onSelect({ ...selection, layer })}
                >
                  {layer}
                </Button>
              ))}
            </fieldset>
          )}
          <Layer key={`${selection.layer}`} map={map} layer={selection.layer} search={search} />
        </>
      )}
    </GlassCard>
  );
}

type Read = { map: MemoryMap; tensors: readonly MemoryTensor[] } | { map: MemoryMap; error: string } | null;

function Layer({ map, layer, search }: { map: MemoryMap; layer: number | null; search: string }) {
  const [read, setRead] = useState<Read>(null);
  useEffect(() => {
    let isCurrent = true;
    readTensors(layer).then(
      (tensors) => {
        if (isCurrent) setRead({ map, tensors });
      },
      (error: unknown) => {
        if (isCurrent) setRead({ map, error: errorMessage(error) });
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [layer, map]);

  const held = map.devices.flatMap((d) => {
    const groups = d.groups.filter((g) => g.layer === layer);
    return groups.length > 0 ? [{ device: d.buffer.device, groups }] : [];
  });
  const isStale = read !== null && read.map !== map;

  return (
    <>
      {held.map(({ device, groups }) => (
        <Holding
          key={device}
          device={device}
          groups={groups}
          // Not the tensors of the map before beside the groups of this one
          tensors={read && !isStale && 'tensors' in read ? read.tensors.filter((t) => t.device === device) : []}
        />
      ))}
      {read === null ? (
        <>
          <output className="sr-only">Reading the tensors</output>
          <Skeleton className="h-40" />
        </>
      ) : 'error' in read ? (
        <p className="text-sm text-destructive">Tensors unreadable: {read.error}</p>
      ) : (
        <div className={cn(isStale && 'opacity-60')}>
          <TensorTable tensors={read.tensors} search={search} />
        </div>
      )}
    </>
  );
}

/** What one device holds of the layer: its groups, and its tensors in the order of the buffer. */
function Holding({
  device,
  groups,
  tensors,
}: {
  device: string;
  groups: readonly MemoryGroup[];
  tensors: readonly MemoryTensor[];
}) {
  const [ref, width] = useWidth();
  const total = groups.reduce((n, g) => n + g.bytes, 0);
  return (
    <section aria-label={deviceName(device)}>
      <h3 className="text-sm font-medium">
        {deviceName(device)} <span className="num font-normal text-muted-foreground">{formatBytes(total)}</span>
      </h3>
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {groups.map((g) => (
          <li key={g.kind} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-xs"
              style={{ background: backgroundOf(lookOf([g.kind])) }}
            />
            <span className="text-foreground">{MEMORY_KIND_LABEL[g.kind]}</span>
            <span className="num">{formatBytes(g.bytes)}</span>
            <span className="num">{formatPct((100 * g.bytes) / total)}</span>
            {g.tensors > 0 && ` ${formatInt(g.tensors)} ${plural(g.tensors, 'tensor')}`}
          </li>
        ))}
      </ul>
      {tensors.length > 0 && (
        <p className="mt-2.5 text-xs text-muted-foreground">
          Its tensors in the order of the buffer, without the caches:
        </p>
      )}
      {/* The table below has the same figures. */}
      <div ref={ref} aria-hidden="true" className="relative mt-1.5 h-9">
        {tensorRuns(tensors, width).map((run) => (
          <span
            key={run.left}
            title={
              run.tensors.length === 1
                ? `${run.tensors[0]?.name}: ${formatBytes(run.bytes)}`
                : `${run.tensors.length} small tensors: ${formatBytes(run.bytes)}`
            }
            className="absolute inset-y-0 rounded-xs"
            style={{
              left: `${run.left}%`,
              width: `max(1px, calc(${run.width}% - 1px))`,
              background: backgroundOf(lookOf([...new Set(run.tensors.map((t) => t.kind))])),
            }}
          />
        ))}
      </div>
    </section>
  );
}

function TensorTable({ tensors, search }: { tensors: readonly MemoryTensor[]; search: string }) {
  const text = search.trim().toLowerCase();
  const isFound = (t: MemoryTensor) => text !== '' && t.name.toLowerCase().includes(text);
  const hasFound = tensors.some(isFound);
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Tensor</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Shape</TableHead>
            <TableHead>Device</TableHead>
            <TableHead className="text-right">Size</TableHead>
            <TableHead className="text-right">Place in the buffer</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tensors.map((t) => (
            <TableRow key={`${t.device} ${t.offset} ${t.name}`} className={cn(hasFound && !isFound(t) && 'opacity-40')}>
              <TableCell className="num text-xs">{t.name}</TableCell>
              <TableCell>{MEMORY_KIND_LABEL[t.kind]}</TableCell>
              <TableCell className="num text-xs">{t.type}</TableCell>
              <TableCell className="num text-xs">{t.shape.map(formatInt).join(' × ')}</TableCell>
              <TableCell>{deviceName(t.device)}</TableCell>
              <TableCell className="text-right num text-xs">{formatBytes(t.bytes)}</TableCell>
              <TableCell className="text-right num text-xs">{num(1).format(t.offset / MiB)} MiB</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
