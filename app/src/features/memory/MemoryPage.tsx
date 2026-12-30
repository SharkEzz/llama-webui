import { MEMORY_KIND_LABEL, type MemoryKind, type MemoryMap, type Phase, phaseOf } from '@llama-webui/shared';
import { CircleHelp, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useShallow } from 'zustand/react/shallow';
import { GLASS } from '@/components/glass/glass';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { useReducedMotion } from '@/features/topology/useReducedMotion';
import { formatBytes, formatInt, plural } from '@/lib/format';
import { useMemoryMap, watchMemoryMap } from '@/lib/memoryMap';
import { useMonitor } from '@/lib/monitor';
import { useServer } from '@/lib/server';
import { cn } from '@/lib/utils';
import { paceOf, visitsOf } from './flow';
import { FlowBar } from './FlowBar';
import { backgroundOf, KIND_ORDER, kindsIn, kindsOf, lookOf, parseQuery } from './kinds';
import { LayerPanel } from './LayerPanel';
import { type Filter, isFiltering, kept, layoutMap, type Scale } from './layout';
import { MapView } from './MapView';
import { type Selection, selectionIn } from './names';
import { useWidth } from './useWidth';

const SCALES: readonly { scale: Scale; label: string }[] = [
  { scale: 'shared', label: 'Same scale' },
  { scale: 'fill', label: 'Fill the width' },
];

/** Why there is no map. */
const EMPTY: Readonly<Record<Phase, string>> = {
  stopped: 'No model is loaded. The map shows what each graphics card and the RAM hold once a server runs.',
  loading: 'The model is loading: the map arrives once it is ready.',
  sleeping: 'The model sleeps: its memory is released until the next request.',
  idle: 'The buffers of this server are not known: its profile has a -lv below 4, or it does not have /models/sse.',
  prompt: 'The buffers of this server are not known: its profile has a -lv below 4, or it does not have /models/sse.',
  generating:
    'The buffers of this server are not known: its profile has a -lv below 4, or it does not have /models/sse.',
};

const EMPTY_EXTERNAL =
  'This llama-server was started outside llama-webui: the map needs a server started from a profile, whose command and log llama-webui knows.';

/** What each buffer of the loaded model holds, drawn to scale, and the way a token takes through it. */
export function MemoryPage() {
  const map = useMemoryMap((s) => s.map);
  const isLoaded = useMemoryMap((s) => s.loaded);
  const hasFailed = useMemoryMap((s) => s.error);
  const state = useServer((s) => s.view?.state);
  const phase = useMonitor((s) => phaseOf(state, s.snapshot));

  useEffect(() => watchMemoryMap(), []);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Memory map</h1>
        {map && (
          <span className="min-w-0 text-sm text-muted-foreground">
            {map.model}, {formatInt(map.layers)} {plural(map.layers, 'layer')}
          </span>
        )}
      </header>
      {hasFailed && <p className="text-sm text-destructive">Memory map unreadable (API unavailable).</p>}
      {map ? (
        <LoadedMap map={map} phase={phase} />
      ) : isLoaded ? (
        <GlassCard>
          <p className="text-sm text-muted-foreground">{state?.kind === 'external' ? EMPTY_EXTERNAL : EMPTY[phase]}</p>
          {phase === 'stopped' && (
            <Button size="sm" className="mt-3" nativeButton={false} render={<Link to="/server" />}>
              Start a server
            </Button>
          )}
        </GlassCard>
      ) : (
        !hasFailed && <Skeleton className="h-96" />
      )}
    </div>
  );
}

function LoadedMap({ map, phase }: { map: MemoryMap; phase: Phase }) {
  const [ref, width] = useWidth();
  const [params] = useSearchParams();
  const [scale, setScale] = useState<Scale>('shared');
  const [chosenKinds, setKinds] = useState<ReadonlySet<MemoryKind> | null>(null);
  const [search, setSearch] = useState(() => params.get('device') ?? '');
  const [selected, setSelection] = useState<Selection | null>(null);
  /** Null until someone chooses: the token then moves while the server works. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const reducedMotion = useReducedMotion();
  // The map can be replaced, by that of another model too: what is gone from it is no longer chosen.
  const kinds = useMemo(() => kindsIn(map, chosenKinds), [map, chosenKinds]);
  const selection = useMemo(() => selectionIn(map, selected), [map, selected]);

  // The name and the size of a card do not change with a sample: compared one by one, they keep the layout.
  const gpus = useMonitor(
    useShallow((s) => s.snapshot?.allGpus.map((g) => `${g.busId}\n${g.vramTotalBytes}\n${g.name}`) ?? []),
  );
  const { cards, capacities } = useMemo(() => {
    const rows = gpus.map((row) => row.split('\n'));
    return {
      cards: new Map(rows.map(([busId = '', , name = '']) => [busId, name])),
      capacities: new Map(rows.flatMap(([busId = '', total]) => (Number(total) > 0 ? [[busId, Number(total)]] : []))),
    };
  }, [gpus]);
  const tps = useMonitor((s) => (phase === 'generating' ? (s.snapshot?.rates.genTps ?? null) : null));

  const drawing = useMemo(
    () => (width > 0 ? layoutMap({ map, width, scale, capacities }) : null),
    [map, width, scale, capacities],
  );
  const visits = useMemo(() => (drawing ? visitsOf(map, drawing) : []), [map, drawing]);
  const filter = useMemo<Filter>(() => ({ kinds, query: parseQuery(search) }), [kinds, search]);
  const pace = paceOf(tps);
  const isBusy = phase === 'generating' || phase === 'prompt';
  const isRunning = chosen ?? (isBusy && !reducedMotion);

  return (
    <>
      <div className={cn(GLASS, 'flex flex-wrap items-center gap-x-4 gap-y-3 p-3')}>
        <KindFilter map={map} kinds={kinds} onChange={setKinds} />
        <div className="ml-auto flex flex-wrap items-center gap-3 max-md:ml-0">
          <div className="relative w-64 max-w-full">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Search the map"
              placeholder="Layer, kind, tensor or device"
              className="pl-8"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <ScaleChoice scale={scale} onChange={setScale} />
          <Guide map={map} />
        </div>
      </div>
      <GlassCard contentClassName="flex flex-col gap-5">
        <div ref={ref} className="min-h-64">
          {drawing && (
            <MapView
              drawing={drawing}
              visits={visits}
              cards={cards}
              filter={filter}
              selection={selection}
              onSelect={setSelection}
              passMs={pace.passMs}
              running={isRunning}
            />
          )}
        </div>
        <output className="text-xs text-muted-foreground empty:hidden">
          {drawing && isFiltering(filter) && <Found {...kept(drawing, filter)} />}
        </output>
        <FlowBar visits={visits} phase={phase} tps={tps} pace={pace} running={isRunning} onRun={setChosen} />
      </GlassCard>
      {selection && <LayerPanel map={map} selection={selection} search={search} onSelect={setSelection} />}
    </>
  );
}

const Found = ({ blocks, bytes }: { blocks: number; bytes: number }) =>
  blocks === 0
    ? 'Nothing matches.'
    : `${formatInt(blocks)} ${plural(blocks, 'block')} ${blocks === 1 ? 'matches' : 'match'}, ${formatBytes(bytes)}.`;

/** The legend, which also filters: a kind that is chosen stays lit, the others fade. */
function KindFilter({
  map,
  kinds,
  onChange,
}: {
  map: MemoryMap;
  kinds: ReadonlySet<MemoryKind> | null;
  onChange: (kinds: ReadonlySet<MemoryKind> | null) => void;
}) {
  const present = kindsOf(map);
  const toggle = (kind: MemoryKind) => {
    const next = new Set(kinds);
    if (!next.delete(kind)) next.add(kind);
    onChange(next.size === 0 ? null : next);
  };
  return (
    <fieldset aria-label="Kinds shown" className="flex min-w-0 flex-wrap gap-1.5">
      {KIND_ORDER.filter((kind) => present.has(kind)).map((kind) => (
        <button
          key={kind}
          type="button"
          aria-pressed={kinds?.has(kind) ?? false}
          onClick={() => toggle(kind)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
            kinds?.has(kind) && 'bg-accent ring-1 ring-surface-border-bright',
            kinds !== null && !kinds.has(kind) && 'text-muted-foreground',
          )}
        >
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-xs"
            style={{ background: backgroundOf(lookOf([kind])) }}
          />
          {MEMORY_KIND_LABEL[kind]}
        </button>
      ))}
    </fieldset>
  );
}

function ScaleChoice({ scale, onChange }: { scale: Scale; onChange: (scale: Scale) => void }) {
  return (
    <fieldset aria-label="Scale" className="inline-flex min-w-0 gap-0.5 rounded-lg bg-well p-0.5 inset-shadow-well">
      {SCALES.map((s) => (
        <button
          key={s.scale}
          type="button"
          aria-pressed={scale === s.scale}
          onClick={() => onChange(s.scale)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
            scale === s.scale
              ? 'bg-card text-foreground shadow-surface ring-1 ring-surface-border'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {s.label}
        </button>
      ))}
    </fieldset>
  );
}

/** How to read the map, where it comes from, and what it cannot know. */
function Guide({ map }: { map: MemoryMap }) {
  const gap = Math.max(0, ...map.devices.map((d) => Math.abs(d.gapBytes)));
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="secondary" size="sm" />}>
        <CircleHelp aria-hidden="true" />
        How to read it
      </PopoverTrigger>
      <PopoverContent align="end" className="w-88 max-w-[calc(100vw-2rem)] gap-2 px-3.5 py-3">
        <PopoverTitle className="text-[0.9375rem] font-semibold tracking-tight">How to read the map</PopoverTitle>
        <ul className="list-disc space-y-1.5 pl-4 text-xs text-muted-foreground">
          <li>
            A strip is a graphics card or the RAM, a column is a layer, and the area of a block is its size. Hatched: a
            cache. Neighbors too small to be seen are drawn as one block, with all their bytes.
          </li>
          <li>
            Select a block for its tensors. The arrow keys go from one block to the next, Escape closes the details.
          </li>
          <li>
            {map.source === 'dry-run'
              ? 'The tensors in use, their order and the path of a token come from llama.cpp itself, asked before the launch without loading the model.'
              : 'Computed from the header of the model and the arguments of the server: the path of a token inside a layer is a usual one.'}{' '}
            {map.estimated
              ? 'Tensors are split between the cards, or copied on each: the share of each one is an estimate.'
              : 'Which card holds what is worked out from the real size of its buffers.'}
          </li>
          <li>
            The largest difference between a real weights buffer and its tensors is{' '}
            <span className="num text-foreground">{formatBytes(gap)}</span>.
          </li>
          <li>
            The driver does not give the addresses in the memory of a card: a place is the order in the buffer, worked
            out from the order in which llama.cpp creates the tensors.
          </li>
          <li>
            llama-server gives no time per tensor: the order of the path is real, but every step lasts the same here,
            and the token is slowed down.
          </li>
        </ul>
      </PopoverContent>
    </Popover>
  );
}
