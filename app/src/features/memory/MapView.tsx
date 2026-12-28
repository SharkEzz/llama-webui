import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { MEMORY_KIND_LABEL } from '@llama-webui/shared';
import { type KeyboardEvent, memo, useId, useMemo, useRef, useState } from 'react';
import { TooltipContent } from '@/components/ui/tooltip';
import { formatBytes, formatPct } from '@/lib/format';
import { cn } from '@/lib/utils';
import { blockTooltip } from './blockTooltip';
import { hopsOf, type Visit } from './flow';
import { backgroundOf, lookOf } from './kinds';
import {
  axisOf,
  type Block,
  type Drawing,
  type Filter,
  isFiltering,
  keeps,
  neighbor,
  type Section,
  type Strip,
  STRIP,
} from './layout';
import { blockTitle, deviceName, isSelected, type Selection, selectionOf } from './names';
import { useTokenFlow } from './useTokenFlow';

/** Name and size of a card, by PCI address. */
export type CardNames = ReadonlyMap<string, string>;

interface MapViewProps {
  drawing: Drawing;
  visits: readonly Visit[];
  cards: CardNames;
  filter: Filter;
  selection: Selection | null;
  onSelect: (selection: Selection | null) => void;
  /** One pass of the token on screen, in ms, and whether it moves. */
  passMs: number;
  running: boolean;
}

/** The fill of a section without groups. */
const SECTION_FILL: Readonly<Partial<Record<Section, string>>> = {
  compute: 'bg-muted-foreground/35',
  moe: 'bg-muted-foreground/25',
  draft: 'bg-muted-foreground/50',
  gap: 'bg-tone-amber/60',
  rest: 'border border-dashed border-surface-border-bright',
};
/** A block at least this wide holds its name. */
const NAMED_WIDTH = 84;

/** The strips of the devices, to scale, with the token drawn over them. */
export function MapView({ drawing, visits, cards, filter, selection, onSelect, passMs, running }: MapViewProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const { width, height } = drawing;
  useTokenFlow({ canvas, visits, width, height, passMs, running });
  const hops = useMemo(() => hopsOf(visits), [visits]);

  return (
    <div className="relative" style={{ height }}>
      <svg aria-hidden="true" className="absolute inset-0" width={width} height={height}>
        {hops.map((path) => (
          <path key={path} d={path} className="fill-none stroke-muted-foreground/40" strokeDasharray="3 4" />
        ))}
      </svg>
      <Strips drawing={drawing} cards={cards} filter={filter} selection={selection} onSelect={onSelect} />
      <canvas
        ref={canvas}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 text-foreground"
        style={{ width, height }}
      />
      <BlockTooltip drawing={drawing} />
    </div>
  );
}

/** Drawn again only for another layout, filter or selection: not with each sample of the monitor. */
const Strips = memo(function Strips({
  drawing,
  cards,
  filter,
  selection,
  onSelect,
}: Pick<MapViewProps, 'drawing' | 'cards' | 'filter' | 'selection' | 'onSelect'>) {
  const id = useId();
  const [last, setLast] = useState<string | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const known = drawing.strips.some((s) => s.blocks.some((b) => b.key === last));

  const onKeyDown = (event: KeyboardEvent, block: Block) => {
    if (event.key === 'Escape') {
      onSelect(null);
      return;
    }
    const next = neighbor(drawing, block.key, event.key);
    if (!next) return;
    event.preventDefault();
    root.current?.querySelector<HTMLElement>(`[data-block="${CSS.escape(next.key)}"]`)?.focus();
  };

  return (
    <div ref={root}>
      {drawing.strips.map((strip, row) => (
        <div key={strip.device.buffer.device}>
          <StripTitle id={`${id}-${row}`} strip={strip} cards={cards} />
          <fieldset aria-labelledby={`${id}-${row}`} className="contents">
            {strip.blocks.map((block, i) => (
              <BlockButton
                key={block.key}
                block={block}
                filter={filter}
                selected={isSelected(block, selection)}
                // One stop of the Tab key for the whole map; the arrows go from a block to the next.
                tabbable={known ? block.key === last : row === 0 && i === 0}
                onFocus={() => setLast(block.key)}
                onKeyDown={(event) => onKeyDown(event, block)}
                onClick={() => onSelect(isSelected(block, selection) ? null : selectionOf(block, selection))}
              />
            ))}
          </fieldset>
          <Axis strip={strip} width={drawing.width} />
        </div>
      ))}
    </div>
  );
});

function StripTitle({ id, strip, cards }: { id: string; strip: Strip; cards: CardNames }) {
  const { buffer } = strip.device;
  const card = buffer.busId === null ? undefined : cards.get(buffer.busId);
  return (
    <div className="absolute inset-x-0 flex items-center gap-x-3 text-sm" style={{ top: strip.y, height: STRIP.title }}>
      <h3 id={id} className="-ml-1 min-w-0 truncate rounded-sm bg-background/70 px-1 font-medium">
        {deviceName(buffer.device)}
        {card !== undefined && <span className="font-normal text-muted-foreground"> {card}</span>}
      </h3>
      <span className="-mr-1 ml-auto shrink-0 rounded-sm bg-background/70 px-1 text-xs text-muted-foreground">
        <span className="num text-foreground">{formatBytes(strip.bytes)}</span>
        {strip.capacity !== null && (
          <>
            {' '}
            of <span className="num">{formatBytes(strip.capacity)}</span>
          </>
        )}
      </span>
    </div>
  );
}

interface BlockButtonProps {
  block: Block;
  filter: Filter;
  selected: boolean;
  tabbable: boolean;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onClick: () => void;
}

function BlockButton({ block, filter, selected, tabbable, onFocus, onKeyDown, onClick }: BlockButtonProps) {
  const { rect, parts, section } = block;
  const title = blockTitle(block);
  const isFiltered = isFiltering(filter);
  const dim = (kept: boolean) => (isFiltered && !kept ? 'opacity-15' : undefined);
  return (
    <TooltipPrimitive.Trigger
      handle={blockTooltip}
      payload={block.key}
      delay={0}
      render={
        <button
          type="button"
          data-block={block.key}
          aria-label={`${title}, ${formatBytes(block.bytes)}`}
          aria-pressed={selected}
          tabIndex={tabbable ? 0 : -1}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          onClick={onClick}
        />
      }
      className={cn(
        'absolute cursor-pointer rounded-xs outline-none hover:z-10 hover:ring-2 hover:ring-foreground/70 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-foreground',
        selected && 'z-10 ring-2 ring-primary-ink',
      )}
      style={{ left: rect.x, top: rect.y, width: Math.max(1, rect.w - 1), height: rect.h }}
    >
      {parts.length === 0 && (
        <span className={cn('absolute inset-0 rounded-xs', SECTION_FILL[section], dim(keeps(filter, block, null)))} />
      )}
      {parts.map((part) => (
        <span
          key={part.kinds.join(' ')}
          className={cn('absolute inset-x-0', dim(keeps(filter, block, part.kinds)))}
          style={{ top: part.rect.y - rect.y, height: part.rect.h, background: backgroundOf(lookOf(part.kinds)) }}
        />
      ))}
      {block.layers.length === 0 && rect.w >= NAMED_WIDTH && (
        <span
          className={cn(
            'absolute inset-x-1.5 top-1.5 truncate text-left text-[11px]',
            parts.length > 0 ? 'text-background' : 'text-muted-foreground',
            dim(
              block.groups.length > 0
                ? keeps(
                    filter,
                    block,
                    block.groups.map((g) => g.kind),
                  )
                : keeps(filter, block, null),
            ),
          )}
        >
          {title}
        </span>
      )}
    </TooltipPrimitive.Trigger>
  );
}

const AXIS = 'absolute text-[10.5px] leading-none whitespace-nowrap';

function Axis({ strip, width }: { strip: Strip; width: number }) {
  const { layers, sections } = axisOf(strip, width);
  const y = strip.y + STRIP.title + STRIP.blocks;
  return (
    <div aria-hidden="true">
      {layers.map(({ x, text }) => (
        <span key={x} className={cn(AXIS, 'num text-muted-foreground')} style={{ left: x, top: y + 5 }}>
          {text}
        </span>
      ))}
      {sections.map(({ x, text }) => (
        <span
          key={x}
          className={cn(AXIS, 'text-foreground/80')}
          style={{ left: x, top: y + (layers.length > 0 ? 20 : 5) }}
        >
          {text}
        </span>
      ))}
    </div>
  );
}

function BlockTooltip({ drawing }: { drawing: Drawing }) {
  return (
    <TooltipPrimitive.Root handle={blockTooltip}>
      {({ payload }) => {
        const block = drawing.strips.flatMap((s) => s.blocks).find((b) => b.key === payload);
        return block ? <BlockSummary block={block} /> : null;
      }}
    </TooltipPrimitive.Root>
  );
}

function BlockSummary({ block }: { block: Block }) {
  return (
    <TooltipContent sideOffset={6} className="flex-col items-start gap-1">
      <span>
        <span className="font-medium">{blockTitle(block)}</span> <span className="num">{formatBytes(block.bytes)}</span>
      </span>
      {block.parts.length > 0 && (
        <span className="grid grid-cols-[auto_auto_auto] gap-x-3">
          {block.parts.toReversed().map((part) => (
            <span key={part.kinds.join(' ')} className="contents">
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-0.75 w-2.5 shrink-0 rounded-full"
                  style={{ background: lookOf(part.kinds).color }}
                />
                {part.kinds.map((kind) => MEMORY_KIND_LABEL[kind]).join(', ')}
              </span>
              <span className="text-right num">{formatBytes(part.bytes)}</span>
              <span className="text-right num opacity-75">{formatPct((100 * part.bytes) / block.bytes)}</span>
            </span>
          ))}
        </span>
      )}
    </TooltipContent>
  );
}
