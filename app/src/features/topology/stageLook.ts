import { pcieBps, type TopologyGraph, type TopologyLink, type TopologyNode } from '@llama-webui/shared';
import { TONE_VAR, type Tone } from '@/components/glass/tones';
import { type Level, type LinkBadge, type LinkFlow, linkBadge, linkShown, type PeerFlow, type PeerLink } from './flows';
import { type Direction, trackLook } from './streaks';
import type { LinkGeo, PeerGeo, ViewLayout } from './tree';

/* How the stage draws each link: pure, so that the look of the drawing is tested without a DOM. */

/** The thickest track: the widest link of today's cards, Gen5 x16. A wider one (Gen6) is drawn as thick. */
const WIDEST_BPS = pcieBps(5, 16) ?? 1;

export const LEVEL_COLOR: Record<Exclude<Level, 'ok'>, string> = {
  warn: 'var(--warning)',
  crit: 'var(--destructive)',
};

export function trackWidth(link: TopologyLink, flow: LinkFlow | undefined): number {
  if (link.kind === 'memory') return 9;
  if (link.kind === 'internal') return 2;
  return 3 + 6.5 * Math.sqrt(Math.min(1, Math.max(0, flow?.maxBps ?? 0) / WIDEST_BPS));
}

/** A link's own color: the tone of the GPU it reaches, indigo for the memory, teal for the rest. */
export function toneOfLink(link: TopologyLink, to: TopologyNode | undefined, tones: Map<string, Tone>): string {
  if (link.kind === 'memory') return 'var(--tone-indigo)';
  const tone = to?.kind === 'gpu' ? tones.get(to.id) : undefined;
  return tone ? TONE_VAR[tone] : 'var(--tone-teal)';
}

/** A placed link of the graph, with the block it reaches and its own color. */
export interface StageLink {
  geo: LinkGeo;
  link: TopologyLink;
  to: TopologyNode | undefined;
  tone: string;
}

/** The links of the layout that the graph has, in the order of the layout. */
export function stageLinks(graph: TopologyGraph, layout: ViewLayout, tones: Map<string, Tone>): StageLink[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const byId = new Map(graph.links.map((l) => [l.id, l]));
  return layout.links.flatMap((geo) => {
    const link = byId.get(geo.id);
    if (!link) return [];
    const to = nodes.get(link.to);
    return [{ geo, link, to, tone: toneOfLink(link, to, tones) }];
  });
}

/** The attributes of a link's track: faint at rest, its tone (or its level's color) at the share its traffic gives. */
export function trackStroke(
  link: TopologyLink,
  flow: LinkFlow | undefined,
  tone: string,
  busy: boolean,
  reducedMotion: boolean,
): { width: string; dash: string | undefined; stroke: string } {
  const { share, dashed } = trackLook(link, flow, busy, reducedMotion);
  const color = flow && flow.level !== 'ok' ? LEVEL_COLOR[flow.level] : tone;
  return {
    width: trackWidth(link, flow).toFixed(1),
    dash: dashed ? '10 8' : undefined,
    stroke:
      share === null
        ? 'color-mix(in oklch, var(--foreground) 13%, transparent)'
        : `color-mix(in oklch, ${color} ${share}%, transparent)`,
  };
}

/** The attributes of a peer-to-peer link's dotted line. */
export function peerStroke(
  peer: PeerGeo,
  flow: PeerFlow | undefined,
  busy: boolean,
  reducedMotion: boolean,
): { stroke: string; width: number; opacity: number } {
  // Under reduced motion a link with traffic is drawn stronger, in place of its dots
  const strong = reducedMotion && flow !== undefined && linkShown(flow, busy);
  return {
    stroke: strong ? 'var(--foreground)' : 'var(--muted-foreground)',
    width: strong ? 2.5 : 1.5,
    opacity: peer.confirmed ? 0.85 : 0.5,
  };
}

/** What a link's label holds: its current state and its traffic; null when it has neither. */
export function linkChip(
  link: TopologyLink,
  to: TopologyNode,
  flow: LinkFlow | undefined,
  spec: string | undefined,
  busy: boolean,
): { spec: string | undefined; badge: LinkBadge | null } | null {
  const badge = flow ? linkBadge(link, to, flow, busy) : null;
  if (!spec && !badge) return null;
  return { spec, badge };
}

/**
 * The color of a link's streaks one way, before the canvas resolves it: the dots of a peer-to-peer link take the tone
 * of the card that sends them (`fwd`: from its `from` card), any other link its own tone; a level other than `ok`
 * its level's color.
 */
export function streakTone(
  id: string,
  level: Level,
  direction: Direction,
  toneOf: Map<string, string>,
  peerById: Map<string, PeerLink>,
  tones: Map<string, Tone>,
): string {
  if (level !== 'ok') return LEVEL_COLOR[level];
  const peer = peerById.get(id);
  const sender = peer ? tones.get(direction === 'fwd' ? peer.from : peer.to) : undefined;
  return sender ? TONE_VAR[sender] : (toneOf.get(id) ?? 'var(--tone-teal)');
}
