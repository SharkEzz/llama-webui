import { HOST_MEMORY, type MemoryMap, type MemoryStep, type Phase } from '@llama-webui/shared';
import { fmt, formatInt, formatRate } from '@/lib/format';
import { type Drawing, groupKey, type Place, type Rect } from './layout';

/*
 * A token on its way through the model: the groups in the order of llama.cpp's graph. The order is real, the time of
 * each step is not known: every step lasts the same, and a pass is slowed down until it can be followed.
 */

/** A group a token goes through, at its place on each device that works on it: several when they share its tensors. */
export interface Visit {
  layer: MemoryStep['layer'];
  kind: MemoryStep['kind'];
  stops: { device: string; place: Place }[];
}

/**
 * The steps that have a place, in order. The map has a step per device: when the tensors are split between the cards
 * (`estimated`), the steps of a group on several cards are one visit, as the cards work on it together.
 */
export function visitsOf({ steps, estimated }: Pick<MemoryMap, 'steps' | 'estimated'>, drawing: Drawing): Visit[] {
  const visits: Visit[] = [];
  for (const { device, layer, kind } of steps) {
    const place = drawing.places.get(groupKey(device, layer, kind));
    if (!place) continue;
    const last = visits.at(-1);
    const isShared =
      estimated &&
      device !== HOST_MEMORY &&
      last?.layer === layer &&
      last.kind === kind &&
      last.stops.every((stop) => stop.device !== HOST_MEMORY && stop.device !== device);
    if (isShared) last.stops.push({ device, place });
    else visits.push({ layer, kind, stops: [{ device, place }] });
  }
  return visits;
}

/** Whether the token changes device from `a` to `b`: none of the devices of `b` was at work on `a`. */
const isMove = (a: Visit, b: Visit): boolean =>
  !b.stops.some((stop) => a.stops.some(({ device }) => device === stop.device));

/** From one device to another, drawn from the edge of a block to the edge of the next one. */
export interface Hop {
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export function hopBetween(a: Rect, b: Rect): Hop {
  const down = b.y > a.y;
  return {
    from: { x: a.x + a.w / 2, y: down ? a.y + a.h : a.y },
    to: { x: b.x + b.w / 2, y: down ? b.y : b.y + b.h },
  };
}

/** The hops of a token from `a` to `b`, one to each device it reaches; none when it stays where it is. */
const hopsBetween = (a: Visit, b: Visit): Hop[] =>
  isMove(a, b) ? a.stops.flatMap((from) => b.stops.map((to) => hopBetween(from.place.block, to.place.block))) : [];

/** The control points of the curve of a hop. */
export function bend({ from, to }: Hop): [number, number, number, number] {
  const dy = (to.y - from.y) / 2;
  return [from.x, from.y + dy, to.x, to.y - dy];
}

export const hopPath = (hop: Hop): string => {
  const [ax, ay, bx, by] = bend(hop);
  const n = (v: number) => v.toFixed(1);
  return `M${n(hop.from.x)} ${n(hop.from.y)}C${n(ax)} ${n(ay)} ${n(bx)} ${n(by)} ${n(hop.to.x)} ${n(hop.to.y)}`;
};

/** Every way a token goes from a device to another, once each. */
export function hopsOf(visits: readonly Visit[]): string[] {
  const paths = new Set<string>();
  visits.forEach((visit, i) => {
    const before = visits[i - 1];
    if (before) for (const hop of hopsBetween(before, visit)) paths.add(hopPath(hop));
  });
  return [...paths];
}

/**
 * The devices in the order a token reaches them, those it reaches together in one entry (“Host → CUDA0 + CUDA1”), and
 * how often it changes device, back and forth included.
 */
export function routeOf(visits: readonly Visit[]): { devices: string[][]; hops: number } {
  const seen = new Set<string>();
  const devices: string[][] = [];
  let hops = 0;
  visits.forEach((visit, i) => {
    const before = visits[i - 1];
    if (before && isMove(before, visit)) hops++;
    const reached = visit.stops.map((stop) => stop.device).filter((device) => !seen.has(device));
    if (reached.length === 0) return;
    devices.push(reached);
    for (const device of reached) seen.add(device);
  });
  return { devices, hops };
}

/** A pass lasts at least this long on screen, in ms. */
export const MIN_PASS_MS = 2500;
const SLOWDOWNS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000] as const;

export interface Pace {
  /** One pass on screen, in ms. */
  passMs: number;
  /** How many times slower than measured; null without a measured rate. */
  slowdown: number | null;
}

/** The pace of a pass per token at `tps` tokens per second, slowed down by a round factor to stay readable. */
export function paceOf(tps: number | null): Pace {
  if (tps === null || !(tps > 0)) return { passMs: 2 * MIN_PASS_MS, slowdown: null };
  const real = 1000 / tps;
  const slowdown = SLOWDOWNS.find((k) => real * k >= MIN_PASS_MS) ?? Math.ceil(MIN_PASS_MS / real);
  return { passMs: real * slowdown, slowdown };
}

/** What the speed of the token on screen stands for. */
export function paceText(phase: Phase, tps: number | null, { slowdown }: Pace): string {
  if (phase === 'generating' && tps !== null && slowdown !== null)
    return `${formatRate(tps)} measured: a token every ${fmt(1000 / tps, 1)} ms, shown ${formatInt(slowdown)}× slower.`;
  if (phase === 'generating')
    return 'Generating, without a new token since the last sample: shown at a pace of its own.';
  if (phase === 'prompt') return 'Reading the prompt: a pass carries a batch of tokens, its pace is not measured.';
  return 'Nothing is generated now: an example, at a pace of its own.';
}

/** A position kept from a longer model is the last step of this one. */
export const within = (visits: readonly Visit[], position: number): number =>
  position < visits.length ? position : visits.length - 1;

/** Steps a block stays lit after the token left it, as a share of the pass. */
const TRAIL = 0.07;

/** The parts still lit at `position` (in steps), the oldest first, with their strength; the token's own are 1. */
export function lit(visits: readonly Visit[], kept: number): { rect: Rect; strength: number }[] {
  const position = within(visits, kept);
  const at = Math.floor(position);
  const length = Math.max(4, visits.length * TRAIL);
  const byRect = new Map<Rect, number>();
  for (let i = Math.max(0, Math.ceil(position - length)); i <= at; i++) {
    const strength = i === at ? 1 : (0.6 * (length - (position - i))) / length;
    for (const { place } of visits[i]?.stops ?? []) {
      byRect.delete(place.part);
      byRect.set(place.part, strength);
    }
  }
  return [...byRect].map(([rect, strength]) => ({ rect, strength }));
}

/** The hops of the trail at `position`, with their strength. */
export function litHops(visits: readonly Visit[], kept: number): { hop: Hop; strength: number }[] {
  const position = within(visits, kept);
  const at = Math.floor(position);
  const length = Math.max(8, visits.length * TRAIL * 2);
  const out: { hop: Hop; strength: number }[] = [];
  for (let i = Math.max(1, Math.ceil(position - length)); i <= at; i++) {
    const [a, b] = [visits[i - 1], visits[i]];
    if (!a || !b) continue;
    const strength = (length - (position - i)) / length;
    for (const hop of hopsBetween(a, b)) out.push({ hop, strength });
  }
  return out;
}

/** Draws the token at `position`: the lit blocks, then the hops. `ink` is the color of the light. */
export function drawFlow(
  ctx: CanvasRenderingContext2D,
  options: { visits: readonly Visit[]; position: number; ink: string; width: number; height: number; ratio: number },
): void {
  const { visits, position, ink, width, height, ratio } = options;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (visits.length === 0) return;
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  for (const { rect, strength } of lit(visits, position)) {
    // A part under two px high still shows where the token is.
    const h = Math.max(2, rect.h);
    const w = Math.max(2, rect.w - 1);
    ctx.globalAlpha = 0.55 * strength;
    ctx.fillRect(rect.x, rect.y, w, h);
    if (strength === 1) {
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2;
      ctx.strokeRect(rect.x - 1, rect.y - 1, w + 2, h + 2);
    }
  }
  ctx.lineWidth = 2;
  for (const { hop, strength } of litHops(visits, position)) {
    const [ax, ay, bx, by] = bend(hop);
    ctx.globalAlpha = 0.9 * strength;
    ctx.beginPath();
    ctx.moveTo(hop.from.x, hop.from.y);
    ctx.bezierCurveTo(ax, ay, bx, by, hop.to.x, hop.to.y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
