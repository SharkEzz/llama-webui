import type { MemoryStep } from '@llama-webui/shared';
import { type Drawing, groupKey, type Place, type Rect } from './layout';

/*
 * A token on its way through the model: the groups in the order of llama.cpp's graph. The order is real, the time of
 * each step is not known: every step lasts the same, and a pass is slowed down until it can be followed.
 */

/** A step at its place in the drawing. */
export interface Visit {
  step: MemoryStep;
  place: Place;
}

/** The steps that have a place, in order. */
export function visitsOf(steps: readonly MemoryStep[], drawing: Drawing): Visit[] {
  return steps.flatMap((step) => {
    const place = drawing.places.get(groupKey(step.device, step.layer, step.kind));
    return place ? [{ step, place }] : [];
  });
}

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
    if (before && before.step.device !== visit.step.device)
      paths.add(hopPath(hopBetween(before.place.block, visit.place.block)));
  });
  return [...paths];
}

/** “Host → CUDA0 → CUDA1”, or how often a token changes device when it goes back and forth. */
export function routeOf(steps: readonly MemoryStep[]): { devices: string[]; hops: number } {
  const devices: string[] = [];
  let hops = 0;
  steps.forEach((step, i) => {
    const before = steps[i - 1];
    if (before && before.device !== step.device) hops++;
    if (!devices.includes(step.device)) devices.push(step.device);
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

/** Steps a block stays lit after the token left it, as a share of the pass. */
const TRAIL = 0.07;

/** The blocks still lit at `position` (in steps), the oldest first, with their strength; the token's own is 1. */
export function lit(visits: readonly Visit[], position: number): { index: number; strength: number }[] {
  const at = Math.min(visits.length - 1, Math.floor(position));
  const length = Math.max(4, visits.length * TRAIL);
  const byRect = new Map<Rect, { index: number; strength: number }>();
  for (let i = Math.max(0, Math.ceil(position - length)); i <= at; i++) {
    const visit = visits[i];
    if (!visit) continue;
    byRect.delete(visit.place.part);
    byRect.set(visit.place.part, { index: i, strength: i === at ? 1 : (0.6 * (length - (position - i))) / length });
  }
  return [...byRect.values()];
}

/** The hops of the trail at `position`, with their strength. */
export function litHops(visits: readonly Visit[], position: number): { hop: Hop; strength: number }[] {
  const at = Math.min(visits.length - 1, Math.floor(position));
  const length = Math.max(8, visits.length * TRAIL * 2);
  const out: { hop: Hop; strength: number }[] = [];
  for (let i = Math.max(1, Math.ceil(position - length)); i <= at; i++) {
    const [a, b] = [visits[i - 1], visits[i]];
    if (a && b && a.step.device !== b.step.device)
      out.push({ hop: hopBetween(a.place.block, b.place.block), strength: (length - (position - i)) / length });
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
  for (const { index, strength } of lit(visits, position)) {
    const rect = visits[index]!.place.part;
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
