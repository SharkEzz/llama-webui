import { pcieBps, type TopologyLink, type TopologyNode } from '@llama-webui/shared';
import { describe, expect, test } from 'vitest';
import { TONE_VAR, type Tone } from '@/components/glass/tones';
import { MINE } from './fixtures';
import { type LinkFlow, linkBadge, type PeerFlow, type PeerLink } from './flows';
import { layoutCards } from './layoutCards';
import { linkChip, peerStroke, stageLinks, streakTone, toneOfLink, trackStroke, trackWidth } from './stageLook';
import { trackLook } from './streaks';

const flow = (o: Partial<LinkFlow> = {}): LinkFlow => ({
  fwdBps: null,
  backBps: null,
  activity: null,
  capacityBps: null,
  maxBps: null,
  ratio: null,
  level: 'ok',
  ...o,
});
const linkOf = (kind: TopologyLink['kind']): TopologyLink => MINE.links.find((l) => l.kind === kind)!;
const nodeOf = (id: string): TopologyNode => MINE.nodes.find((n) => n.id === id)!;
const gpus = MINE.nodes.filter((n) => n.kind === 'gpu').map((n) => n.id);
/** A PCIe link from the CPU to a GPU. */
const toGpu = MINE.links.find((l) => l.kind === 'pcie' && l.to === gpus[0])!;
const toDrive = MINE.links.find((l) => l.kind === 'pcie' && nodeOf(l.to).kind === 'nvme')!;
const REST = 'color-mix(in oklch, var(--foreground) 13%, transparent)';

describe('trackWidth', () => {
  test('memory and internal links have a fixed width, a PCIe link grows with its capacity', () => {
    expect(trackWidth(linkOf('memory'), undefined)).toBe(9);
    expect(trackWidth(linkOf('internal'), undefined)).toBe(2);
    expect(trackWidth(toGpu, undefined)).toBe(3);
    expect(trackWidth(toGpu, flow({ maxBps: pcieBps(5, 16) }))).toBeCloseTo(9.5, 9);
  });
});

describe('toneOfLink', () => {
  test('indigo for the memory, the tone of the GPU a link reaches, teal for the rest', () => {
    const tones = new Map<string, Tone>([[gpus[0]!, 'amber']]);
    expect(toneOfLink(linkOf('memory'), nodeOf('ram'), tones)).toBe('var(--tone-indigo)');
    expect(toneOfLink(toGpu, nodeOf(toGpu.to), tones)).toBe(TONE_VAR.amber);
    expect(toneOfLink(toGpu, nodeOf(toGpu.to), new Map())).toBe('var(--tone-teal)');
    expect(toneOfLink(toDrive, nodeOf(toDrive.to), tones)).toBe('var(--tone-teal)');
  });
});

describe('stageLinks', () => {
  test('each placed link of the graph, in the order of the layout, a placed link the graph lacks skipped', () => {
    const layout = layoutCards(MINE, []);
    const ghost = { ...layout.links[0]!, id: 'ghost' };
    const links = stageLinks(MINE, { ...layout, links: [...layout.links, ghost] }, new Map());
    expect(links.map((l) => l.geo.id)).toEqual(layout.links.map((g) => g.id));
    for (const l of links) {
      expect(l.link.id).toBe(l.geo.id);
      expect(l.to?.id).toBe(l.link.to);
      expect(l.tone).toBe(toneOfLink(l.link, l.to, new Map()));
    }
  });
});

describe('trackStroke', () => {
  test('a link at rest is a faint solid track', () => {
    expect(trackStroke(toGpu, undefined, TONE_VAR.blue, true, false)).toEqual({
      width: '3.0',
      dash: undefined,
      stroke: REST,
    });
  });

  test('a link with traffic takes its level color over its tone, at the share trackLook gives', () => {
    const busy = flow({ fwdBps: 1e9, level: 'warn', maxBps: pcieBps(4, 4) });
    const { share } = trackLook(toGpu, busy, true, false);
    expect(share).not.toBeNull();
    expect(trackStroke(toGpu, busy, TONE_VAR.blue, true, false)).toEqual({
      width: trackWidth(toGpu, busy).toFixed(1),
      dash: undefined,
      stroke: `color-mix(in oklch, var(--warning) ${share}%, transparent)`,
    });
    const ok = flow({ fwdBps: 1e9 });
    expect(trackStroke(toGpu, ok, TONE_VAR.blue, true, false).stroke).toBe(
      `color-mix(in oklch, var(--tone-blue) ${trackLook(toGpu, ok, true, false).share}%, transparent)`,
    );
  });

  test('under reduced motion a busy track with no CPU activity is dashed, strong', () => {
    expect(trackStroke(toGpu, flow({ fwdBps: 1e9 }), TONE_VAR.blue, true, true)).toEqual({
      width: '3.0',
      dash: '10 8',
      stroke: 'color-mix(in oklch, var(--tone-blue) 70%, transparent)',
    });
  });
});

describe('peerStroke', () => {
  const peers: PeerLink[] = [{ id: 'p2p:0', from: gpus[0]!, to: gpus[1]!, confirmed: true }];
  const geo = layoutCards(MINE, peers).peers[0]!;
  const moving: PeerFlow = { fwdBps: 1e9, backBps: null, capacityBps: null };

  test('a peer-to-peer link is a dotted line, fainter when not confirmed', () => {
    expect(peerStroke(geo, undefined, true, false)).toEqual({
      stroke: 'var(--muted-foreground)',
      width: 1.5,
      opacity: 0.85,
    });
    expect(peerStroke({ ...geo, confirmed: false }, undefined, true, false).opacity).toBe(0.5);
    expect(peerStroke(geo, moving, true, false).width).toBe(1.5);
  });

  test('under reduced motion a peer-to-peer link with traffic is drawn stronger, in place of its dots', () => {
    expect(peerStroke(geo, moving, true, true)).toEqual({ stroke: 'var(--foreground)', width: 2.5, opacity: 0.85 });
    expect(peerStroke(geo, { ...moving, fwdBps: 1 }, true, true).width).toBe(1.5);
  });
});

describe('linkChip', () => {
  const to = nodeOf(toGpu.to);

  test('no label for a link with neither its state nor traffic', () => {
    expect(linkChip(toGpu, to, undefined, undefined, true)).toBeNull();
  });

  test('the state of the link, then its traffic as linkBadge words it', () => {
    expect(linkChip(toGpu, to, undefined, 'Gen4 x8', true)).toEqual({ spec: 'Gen4 x8', badge: null });
    const busy = flow({ fwdBps: 1e9, capacityBps: 2e9, ratio: 0.5 });
    const badge = linkBadge(toGpu, to, busy, true);
    expect(badge).not.toBeNull();
    expect(linkChip(toGpu, to, busy, undefined, true)).toEqual({ spec: undefined, badge });
  });
});

describe('streakTone', () => {
  const peerById = new Map<string, PeerLink>([['p2p:0', { id: 'p2p:0', from: 'gpu0', to: 'gpu1', confirmed: true }]]);
  const tones = new Map<string, Tone>([
    ['gpu0', 'amber'],
    ['gpu1', 'rose'],
  ]);
  const toneOf = new Map([
    ['p2p:0', 'var(--tone-blue)'],
    ['l:1', TONE_VAR.amber],
  ]);

  test('the dots of a peer-to-peer link take the tone of the card that sends them', () => {
    expect(streakTone('p2p:0', 'ok', 'fwd', toneOf, peerById, tones)).toBe(TONE_VAR.amber);
    expect(streakTone('p2p:0', 'ok', 'back', toneOf, peerById, tones)).toBe(TONE_VAR.rose);
  });

  test('a link takes its own tone, teal without one, and a level other than ok its color', () => {
    expect(streakTone('p2p:0', 'ok', 'fwd', toneOf, peerById, new Map())).toBe('var(--tone-blue)');
    expect(streakTone('l:1', 'ok', 'fwd', toneOf, peerById, tones)).toBe(TONE_VAR.amber);
    expect(streakTone('l:2', 'ok', 'back', toneOf, peerById, tones)).toBe('var(--tone-teal)');
    expect(streakTone('p2p:0', 'crit', 'fwd', toneOf, peerById, tones)).toBe('var(--destructive)');
    expect(streakTone('l:1', 'warn', 'fwd', toneOf, peerById, tones)).toBe('var(--warning)');
  });
});
