import {
  bufferBytes,
  HOST_MEMORY,
  type MemoryDevice,
  type MemoryGroup,
  type MemoryKind,
  type MemoryMap,
  type MemoryTensor,
  MiB,
} from '@llama-webui/shared';
import { KIND_ORDER, type Query } from './kinds';

/*
 * The memory of each device as a strip, to the byte scale: a block's area is its size. A layer is a column, as wide as
 * its bytes, cut by kind over its height. Pure functions of the map and of the width the page has.
 */

/** Heights of a strip, in px: its title, the blocks, the numbers of the layers and the names of the sections. */
export const STRIP = { title: 34, blocks: 112, axis: 34, gap: 22 } as const;
/** A block narrower than this joins its neighbor, a part of a layer lower than `MIN_PART` the other small ones. */
export const MIN_BLOCK = 4;
export const MIN_PART = 3;
/** Under this, bytes no tensor explains are the rounding of the log. */
const GAP_SHOWN = MiB;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `rest`: what the card holds besides this model, or has free. */
export type Section = 'weights' | 'cache' | 'compute' | 'moe' | 'draft' | 'gap' | 'rest';

export const SECTION_LABEL: Readonly<Record<Section, string>> = {
  weights: 'Weights',
  cache: 'Caches',
  compute: 'Compute buffers',
  moe: 'MoE cache',
  draft: 'Draft model',
  gap: 'Not attributed',
  rest: 'Rest of the card',
};

/** The groups of the same kind in a block, one over the other; several kinds when each is too small to see. */
export interface Part {
  kinds: MemoryKind[];
  bytes: number;
  rect: Rect;
}

export interface Block {
  key: string;
  device: string;
  section: Section;
  /** The layers in it: one, or several too small to be drawn apart; none for what is outside of them. */
  layers: number[];
  groups: MemoryGroup[];
  bytes: number;
  rect: Rect;
  /** Empty for a section without groups. */
  parts: Part[];
}

export interface Strip {
  device: MemoryDevice;
  /** What llama-server asked for. */
  bytes: number;
  /** Size of the card, null when it is not known and for the RAM. */
  capacity: number | null;
  y: number;
  blocks: Block[];
}

/** Where a group is drawn: its part, in its block. */
export interface Place {
  part: Rect;
  block: Rect;
}

export interface Drawing {
  width: number;
  height: number;
  strips: Strip[];
  /** Where each group is drawn, by `groupKey`. */
  places: Map<string, Place>;
}

/** `shared`: a byte has the same width on every strip. `fill`: each strip takes the whole width, without its rest. */
export type Scale = 'shared' | 'fill';

export const groupKey = (device: string, layer: number | null, kind: MemoryKind): string =>
  `${device} ${layer ?? ''} ${kind}`;

/** A block before its place is known. */
interface Piece {
  section: Section;
  layers: number[];
  groups: MemoryGroup[];
  bytes: number;
}

const sum = (groups: readonly MemoryGroup[]) => groups.reduce((n, g) => n + g.bytes, 0);
const isCache = (g: MemoryGroup) => g.kind === 'kv' || g.kind === 'state';

/** A piece per layer in the order of the memory, and one per kind outside of them. */
function piecesOf(section: Section, groups: readonly MemoryGroup[]): Piece[] {
  const pieces = new Map<string, Piece>();
  for (const g of groups) {
    const key = g.layer === null ? g.kind : `${g.layer}`;
    const piece = pieces.get(key) ?? { section, layers: g.layer === null ? [] : [g.layer], groups: [], bytes: 0 };
    piece.groups.push(g);
    piece.bytes += g.bytes;
    pieces.set(key, piece);
  }
  return [...pieces.values()];
}

/**
 * Neighbors too narrow to be seen as one block, as soon as they are wide enough together. No byte is lost. Layers never
 * join what is outside of them: a block opens one or the other.
 */
function joined(pieces: readonly Piece[], perByte: number): Piece[] {
  const out: Piece[] = [];
  let open: Piece | null = null;
  const small = (p: Piece) => p.bytes * perByte < MIN_BLOCK;
  const isOutside = (p: Piece) => p.layers.length === 0;
  const isAlike = (a: Piece, b: Piece) => a.section === b.section && isOutside(a) === isOutside(b);
  const merge = (a: Piece, b: Piece): Piece => ({
    section: a.section,
    layers: [...a.layers, ...b.layers],
    groups: [...a.groups, ...b.groups],
    bytes: a.bytes + b.bytes,
  });
  for (const piece of pieces) {
    if (open !== null && isAlike(open, piece) && small(piece) && small(open)) {
      open = merge(open, piece);
      out[out.length - 1] = open;
      continue;
    }
    out.push(piece);
    open = small(piece) ? piece : null;
  }
  return out;
}

/** The parts of a block from its bottom up, the ones too low to be seen together at its top. */
function partsOf(groups: readonly MemoryGroup[], rect: Rect): Part[] {
  const total = sum(groups);
  if (total === 0) return [];
  const all = KIND_ORDER.flatMap((kind) => {
    const bytes = sum(groups.filter((g) => g.kind === kind));
    return bytes > 0 ? [{ kinds: [kind], bytes }] : [];
  });
  const isSmall = (bytes: number) => (rect.h * bytes) / total < MIN_PART;
  const small = all.filter((p) => isSmall(p.bytes));
  const shown =
    small.length < 2
      ? all
      : [
          ...all.filter((p) => !isSmall(p.bytes)),
          { kinds: small.flatMap((p) => p.kinds), bytes: small.reduce((n, p) => n + p.bytes, 0) },
        ];
  let bottom = rect.y + rect.h;
  return shown.map(({ kinds, bytes }) => {
    const h = (rect.h * bytes) / total;
    bottom -= h;
    return { kinds, bytes, rect: { x: rect.x, y: bottom, w: rect.w, h } };
  });
}

/** The sections of a device that llama-server only gives as a total, in the order they are drawn. */
export const totalsOf = ({ buffer, gapBytes }: MemoryDevice) => ({
  gap: gapBytes >= GAP_SHOWN ? gapBytes : 0,
  compute: buffer.computeBytes,
  moe: buffer.moeCacheBytes ?? 0,
  draft: buffer.draftBytes ?? 0,
});

export function layoutMap(options: {
  map: MemoryMap;
  width: number;
  scale: Scale;
  /** Size of the card of each device that has one, by PCI address. */
  capacities: ReadonlyMap<string, number>;
}): Drawing {
  const { map, width, scale, capacities } = options;
  const shown = map.devices.filter((d) => bufferBytes(d.buffer) > 0);
  const strips = shown.map((device) => {
    const { buffer, groups } = device;
    const totals = totalsOf(device);
    const bytes = bufferBytes(buffer);
    const capacity = buffer.busId === null ? null : (capacities.get(buffer.busId) ?? null);
    const scalar = (section: Section, n: number): Piece[] =>
      n > 0 ? [{ section, layers: [], groups: [], bytes: n }] : [];
    const own = [
      ...piecesOf(
        'weights',
        groups.filter((g) => !isCache(g)),
      ),
      ...scalar('gap', totals.gap),
      ...piecesOf('cache', groups.filter(isCache)),
      ...scalar('compute', totals.compute),
      ...scalar('moe', totals.moe),
      ...scalar('draft', totals.draft),
    ];
    // The tensors found for a buffer can take more than its size: the card has the rest of what is drawn.
    const drawn = own.reduce((n, p) => n + p.bytes, 0);
    const rest = scale === 'shared' && capacity !== null ? Math.max(0, capacity - drawn) : 0;
    return { device, bytes, capacity, pieces: [...own, ...scalar('rest', rest)], drawn: drawn + rest };
  });
  const largest = Math.max(1, ...strips.map((s) => s.drawn));
  const pitch = STRIP.title + STRIP.blocks + STRIP.axis + STRIP.gap;
  const places = new Map<string, Place>();

  const placed = strips.map(({ device, bytes, capacity, pieces, drawn }, row): Strip => {
    const name = device.buffer.device;
    const y = row * pitch;
    const perByte = width / (scale === 'fill' ? Math.max(1, drawn) : largest);
    let x = 0;
    const blocks = joined(pieces, perByte).map((piece, i): Block => {
      const rect = { x, y: y + STRIP.title, w: piece.bytes * perByte, h: STRIP.blocks };
      x += rect.w;
      const parts = partsOf(piece.groups, rect);
      for (const g of piece.groups) {
        const part = parts.find((p) => p.kinds.includes(g.kind));
        if (part) places.set(groupKey(name, g.layer, g.kind), { part: part.rect, block: rect });
      }
      const { section, layers, groups, bytes: held } = piece;
      return { key: `${name}:${i}`, device: name, section, layers, groups, bytes: held, rect, parts };
    });
    return { device, bytes, capacity, y, blocks };
  });
  return { width, height: Math.max(0, placed.length * pitch - STRIP.gap), strips: placed, places };
}

/** “12”, “3–8”, “3, 7–9”: layer numbers in order. */
export function layerRange(layers: readonly number[]): string {
  const sorted = [...new Set(layers)].toSorted((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const n of sorted) {
    const last = runs.at(-1);
    if (last?.[1] === n - 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}

/** What the legend and the search field keep: kinds (null for all) and a query. */
export interface Filter {
  kinds: ReadonlySet<MemoryKind> | null;
  query: Query;
}

export const isFiltering = ({ kinds, query }: Filter): boolean =>
  kinds !== null || query.layer !== null || query.kinds !== null || query.text !== '';

const named = (block: Block, text: string) =>
  text === '' ||
  block.device.toLowerCase().includes(text) ||
  SECTION_LABEL[block.section].toLowerCase().includes(text) ||
  (block.device === HOST_MEMORY && 'system memory (ram)'.includes(text));

/** Whether `filter` keeps something of the part `kinds` of a block, or of a block without parts (no `kinds`). */
export function keeps(filter: Filter, block: Block, kinds: readonly MemoryKind[] | null): boolean {
  if (!named(block, filter.query.text)) return false;
  if (kinds === null) return filter.kinds === null && filter.query.layer === null && filter.query.kinds === null;
  return block.groups.some(
    (g) =>
      kinds.includes(g.kind) &&
      (filter.kinds === null || filter.kinds.has(g.kind)) &&
      (filter.query.kinds === null || filter.query.kinds.includes(g.kind)) &&
      (filter.query.layer === null || filter.query.layer === g.layer),
  );
}

/** What the filter keeps in all: its blocks and their bytes, for the search's own count. */
export function kept(drawing: Drawing, filter: Filter): { blocks: number; bytes: number } {
  let blocks = 0;
  let bytes = 0;
  for (const block of drawing.strips.flatMap((s) => s.blocks)) {
    if (block.section === 'rest') continue;
    const found =
      block.groups.length === 0
        ? keeps(filter, block, null)
          ? block.bytes
          : 0
        : sum(block.groups.filter((g) => keeps(filter, { ...block, groups: [g] }, [g.kind])));
    if (found === 0) continue;
    blocks++;
    bytes += found;
  }
  return { blocks, bytes };
}

/** Consecutive tensors of a layer drawn as one: a single one, or neighbors too small to be seen apart. */
export interface TensorRun {
  tensors: MemoryTensor[];
  bytes: number;
  /** In % of the layer's bytes on the device. */
  left: number;
  width: number;
}

/** The tensors of a layer on one device in the order of the buffer, `width` px wide in all. */
export function tensorRuns(tensors: readonly MemoryTensor[], width: number): TensorRun[] {
  const ordered = tensors.toSorted((a, b) => a.offset - b.offset);
  const total = ordered.reduce((n, t) => n + t.bytes, 0);
  if (total === 0 || width <= 0) return [];
  const small = (bytes: number) => (bytes * width) / total < MIN_BLOCK;
  const runs: { tensors: MemoryTensor[]; bytes: number }[] = [];
  let open = false;
  for (const t of ordered) {
    const last = runs.at(-1);
    if (last && open && small(t.bytes)) {
      last.tensors.push(t);
      last.bytes += t.bytes;
      continue;
    }
    runs.push({ tensors: [t], bytes: t.bytes });
    open = small(t.bytes);
  }
  let left = 0;
  return runs.map((run) => {
    const w = (100 * run.bytes) / total;
    const at = left;
    left += w;
    return { tensors: run.tensors, bytes: run.bytes, left: at, width: w };
  });
}

/** The block an arrow key leads to from `key`: the next one of its strip, or the one above or below. */
export function neighbor(drawing: Drawing, key: string, arrow: string): Block | null {
  const row = drawing.strips.findIndex((s) => s.blocks.some((b) => b.key === key));
  const strip = drawing.strips[row];
  if (!strip) return null;
  const at = strip.blocks.findIndex((b) => b.key === key);
  switch (arrow) {
    case 'ArrowRight':
      return strip.blocks[at + 1] ?? null;
    case 'ArrowLeft':
      return strip.blocks[at - 1] ?? null;
    case 'Home':
      return strip.blocks[0] ?? null;
    case 'End':
      return strip.blocks.at(-1) ?? null;
    case 'ArrowDown':
    case 'ArrowUp': {
      const other = drawing.strips[row + (arrow === 'ArrowDown' ? 1 : -1)];
      const from = strip.blocks[at];
      if (!other || !from) return null;
      const middle = from.rect.x + from.rect.w / 2;
      return other.blocks.find((b) => middle < b.rect.x + b.rect.w) ?? other.blocks.at(-1) ?? null;
    }
    default:
      return null;
  }
}

/** A text under a strip, at `x`, that does not touch its neighbors. */
export interface AxisLabel {
  x: number;
  text: string;
}

/** Width of a character of the axis, in px, and the room between two texts. */
const CHAR = 6.4;
const ROOM = 7;

function spaced(labels: readonly AxisLabel[], width: number): AxisLabel[] {
  let end = -ROOM;
  return labels.flatMap(({ x, text }) => {
    const w = text.length * CHAR;
    const at = Math.max(0, Math.min(x, width - w));
    if (at < end + ROOM) return [];
    end = at + w;
    return [{ x: at, text }];
  });
}

/**
 * The number of each layer centered under its block, a range under layers joined in one block wide enough for it, and
 * the name of each section where it starts (the rest of the card has its name inside); those that fit.
 */
export function axisOf(strip: Strip, width: number): { layers: AxisLabel[]; sections: AxisLabel[] } {
  const layers = strip.blocks.flatMap(({ layers: own, rect }) => {
    const text = layerRange(own);
    if (own.length === 0 || (own.length > 1 && text.length * CHAR > rect.w)) return [];
    return [{ x: rect.x + (rect.w - text.length * CHAR) / 2, text }];
  });
  const sections = strip.blocks.flatMap((block, i) =>
    block.section === 'rest' || block.section === strip.blocks[i - 1]?.section
      ? []
      : [{ x: block.rect.x, text: SECTION_LABEL[block.section] }],
  );
  return { layers: spaced(layers, width), sections: spaced(sections, width) };
}
