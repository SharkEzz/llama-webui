import type { TopologyGraph } from '@llama-webui/shared';
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';
import { GLASS } from '@/components/glass/glass';
import type { Tone } from '@/components/glass/tones';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { canvasRatio, ZOOM_MAX, ZOOM_STEP } from './camera';
import { type Level, type LinkFlow, type NodeLive, type PeerFlow, type PeerLink, peerBadge } from './flows';
import { linkChip, peerStroke, type StageLink, stageLinks, trackStroke } from './stageLook';
import { laneStates, peerLaneStates } from './streaks';
import type { PeerGeo, ViewLayout } from './tree';
import { type StageCamera, useStageCamera } from './useStageCamera';
import { useStreaks } from './useStreaks';

/*
 * The frame both views draw in: the drawing at its natural size, whole in the room it has until someone zooms or
 * moves it (the wheel, a drag, the three buttons), with the tracks of the links (SVG), their labels (text) and their
 * streaks (one canvas), and the dots of a peer-to-peer link in use. The blocks are the view's own.
 */

/** What the page hands a view. */
export interface ViewProps {
  graph: TopologyGraph;
  live: Map<string, NodeLive>;
  flows: Map<string, LinkFlow>;
  /** Current state of each PCIe link (“Gen4 x8”), by link id. */
  specs: Map<string, string>;
  peers: readonly PeerLink[];
  /** Estimated traffic and capacity of each peer-to-peer link in use, by link id. */
  peerFlows: Map<string, PeerFlow>;
  tones: Map<string, Tone>;
  /** llama-server is loading, processing a prompt or generating: every link with traffic shows it. */
  busy: boolean;
  reducedMotion: boolean;
}

export interface StageProps extends Pick<
  ViewProps,
  'graph' | 'flows' | 'specs' | 'peers' | 'peerFlows' | 'tones' | 'busy' | 'reducedMotion'
> {
  layout: ViewLayout;
  /** Drawn under everything else (the board's outline). */
  backdrop?: ReactNode;
  /** The blocks, each at its rectangle of the layout. */
  children: ReactNode;
}

const LEVEL_TEXT: Record<Level, string> = {
  ok: 'text-muted-foreground',
  warn: 'text-warning',
  crit: 'text-destructive',
};

const CHIP_BOX =
  'pointer-events-none absolute rounded-lg border border-surface-border bg-popover px-1.5 py-0.5 text-[11px] leading-snug whitespace-nowrap text-muted-foreground';
/** A label centered on its point. */
const CHIP = cn(CHIP_BOX, '-translate-x-1/2 -translate-y-1/2');

export function Stage({
  graph,
  layout,
  flows,
  specs,
  peers,
  peerFlows,
  tones,
  busy,
  reducedMotion,
  backdrop,
  children,
}: StageProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const natural = useMemo(() => ({ w: layout.width, h: layout.height }), [layout.width, layout.height]);
  const view = useStageCamera(natural);
  const { camera, room } = view;
  const ratio = canvasRatio(camera.scale, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);

  const links = useMemo(() => stageLinks(graph, layout, tones), [graph, layout, tones]);
  const peerById = useMemo(() => new Map(peers.map((p) => [p.id, p])), [peers]);
  const states = useMemo(
    () =>
      new Map([
        ...laneStates(graph.links, flows, busy, reducedMotion),
        ...peerLaneStates(peerFlows, busy, reducedMotion),
      ]),
    [graph, flows, peerFlows, busy, reducedMotion],
  );
  useStreaks({ canvas, layout, ratio, states, links, peerById, tones });

  return (
    <div className="relative size-full">
      <div
        ref={view.frame}
        className={cn(
          'relative size-full touch-none overflow-clip select-none',
          view.dragging ? 'cursor-grabbing' : 'cursor-grab',
        )}
        {...view.frameProps}
      >
        <div
          className={cn('absolute top-0 left-0 origin-top-left', room === null && 'invisible')}
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${Math.round(camera.x)}px, ${Math.round(camera.y)}px) scale(${camera.scale})`,
          }}
        >
          {backdrop}
          <Tracks
            links={links}
            peers={layout.peers}
            flows={flows}
            peerFlows={peerFlows}
            busy={busy}
            reducedMotion={reducedMotion}
            width={layout.width}
            height={layout.height}
          />
          {children}
          {/* Above the blocks, which it never covers: a block's glass does not blur again at each frame */}
          <canvas
            ref={canvas}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ width: layout.width, height: layout.height }}
          />
          <LinkChips links={links} flows={flows} specs={specs} busy={busy} />
          <PeerChips graph={graph} peers={layout.peers} peerById={peerById} peerFlows={peerFlows} busy={busy} />
        </div>
      </div>
      <ZoomButtons camera={view} />
    </div>
  );
}

/** The tracks of the links and the dotted lines of the peer-to-peer links. */
function Tracks({
  links,
  peers,
  flows,
  peerFlows,
  busy,
  reducedMotion,
  width,
  height,
}: {
  links: StageLink[];
  peers: readonly PeerGeo[];
  flows: Map<string, LinkFlow>;
  peerFlows: Map<string, PeerFlow>;
  busy: boolean;
  reducedMotion: boolean;
  width: number;
  height: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      className="absolute inset-0 overflow-visible"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {links.map(({ geo, link, tone }) => {
        const look = trackStroke(link, flows.get(link.id), tone, busy, reducedMotion);
        return (
          <path
            key={geo.id}
            d={geo.route.d}
            strokeWidth={look.width}
            strokeDasharray={look.dash}
            stroke={look.stroke}
            className="transition-[stroke] duration-300 ease-[steps(3,end)] motion-reduce:transition-none"
          />
        );
      })}
      {peers.map((peer) => {
        const look = peerStroke(peer, peerFlows.get(peer.id), busy, reducedMotion);
        return (
          <path
            key={peer.id}
            d={peer.route.d}
            stroke={look.stroke}
            strokeWidth={look.width}
            strokeDasharray="2 7"
            opacity={look.opacity}
          />
        );
      })}
    </svg>
  );
}

/** The label of each link: its current state and its traffic. */
function LinkChips({
  links,
  flows,
  specs,
  busy,
}: {
  links: StageLink[];
  flows: Map<string, LinkFlow>;
  specs: Map<string, string>;
  busy: boolean;
}) {
  return links.map(({ geo, link, to }) => {
    if (!geo.badge || !to) return null;
    const chip = linkChip(link, to, flows.get(link.id), specs.get(link.id), busy);
    if (!chip) return null;
    const { spec, badge } = chip;
    return (
      <div key={geo.id} className={CHIP} style={{ left: geo.badge.x, top: geo.badge.y }}>
        <span className="sr-only">{link.kind === 'memory' ? 'Memory link' : `Link of ${to.label}`}: </span>
        {spec && <span className="block text-center num text-faint-foreground">{spec}</span>}
        {badge && (
          <span className="grid grid-cols-[auto_auto] gap-x-2">
            {badge.lines.map((line) => (
              <span key={line.label} className="contents">
                <span>{line.label}</span>
                <span className="text-right num text-foreground">{line.value}</span>
              </span>
            ))}
          </span>
        )}
        {badge?.pct && (
          <span className={cn('block text-center num font-medium', LEVEL_TEXT[badge.level])}>
            {badge.pct} of capacity
          </span>
        )}
      </div>
    );
  });
}

/** The label of each peer-to-peer link: which link it is, its capacity and its estimated traffic. */
function PeerChips({
  graph,
  peers,
  peerById,
  peerFlows,
  busy,
}: {
  graph: TopologyGraph;
  peers: readonly PeerGeo[];
  peerById: Map<string, PeerLink>;
  peerFlows: Map<string, PeerFlow>;
  busy: boolean;
}) {
  return peers.map((geo) => {
    const peer = peerById.get(geo.id);
    if (!peer) return null;
    const badge = peerBadge(graph, peer, peerFlows.get(geo.id), busy);
    const row = geo.anchor === 'left';
    return (
      <div
        key={geo.id}
        className={cn(CHIP_BOX, row ? 'flex -translate-y-1/2 gap-x-3' : '-translate-x-1/2')}
        style={{ left: geo.tag.x, top: geo.tag.y }}
      >
        <span className="block text-center">
          <span className={cn('font-medium', peer.confirmed && 'text-foreground')}>{badge.title}</span>
          {badge.capacity && <span className="num text-faint-foreground"> · {badge.capacity}</span>}
        </span>
        {badge.lines.length > 0 && (
          <span className={row ? 'flex gap-x-3' : 'grid grid-cols-[auto_auto] gap-x-2'}>
            {badge.lines.map((line) => (
              <span key={line.label} className={row ? 'flex gap-x-1.5' : 'contents'}>
                <span>{line.label}</span>
                <span className="text-right num text-foreground">{line.value}</span>
              </span>
            ))}
          </span>
        )}
      </div>
    );
  });
}

/** Zoom in, back to the whole drawing, zoom out. */
function ZoomButtons({ camera }: { camera: StageCamera }) {
  const { scale } = camera.camera;
  return (
    <fieldset aria-label="Zoom" className="absolute right-3 bottom-3 flex min-w-0 flex-col gap-1">
      <Button
        variant="secondary"
        size="icon-sm"
        className={GLASS}
        aria-label="Zoom in"
        title="Zoom in"
        disabled={scale >= ZOOM_MAX}
        onClick={() => camera.zoom(ZOOM_STEP)}
      >
        <ZoomIn aria-hidden="true" />
      </Button>
      <Button
        variant="secondary"
        size="icon-sm"
        className={GLASS}
        aria-label="Reset zoom"
        title="Reset zoom"
        disabled={camera.chosen === null}
        onClick={camera.reset}
      >
        <Maximize aria-hidden="true" />
      </Button>
      <Button
        variant="secondary"
        size="icon-sm"
        className={GLASS}
        aria-label="Zoom out"
        title="Zoom out"
        disabled={scale <= camera.fit.scale}
        onClick={() => camera.zoom(1 / ZOOM_STEP)}
      >
        <ZoomOut aria-hidden="true" />
      </Button>
    </fieldset>
  );
}
