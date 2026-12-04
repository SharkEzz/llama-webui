import { type RefObject, useEffect, useRef } from 'react';
import type { Tone } from '@/components/glass/tones';
import { useTheme } from '@/lib/theme';
import type { PeerLink } from './flows';
import { type StageLink, streakTone } from './stageLook';
import { createStreakLoop, type LaneState, type StreakLoop } from './streaks';
import { resolveColor } from './themeColors';
import type { ViewLayout } from './tree';

/**
 * The streaks of the links and the dots of the peer-to-peer links, drawn on `canvas`: the loop lives as long as the
 * canvas and only runs a timer while a link has streaks. `ratio`: canvas pixels per px of the drawing.
 */
export function useStreaks({
  canvas,
  layout,
  ratio,
  states,
  links,
  peerById,
  tones,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  layout: ViewLayout;
  ratio: number;
  states: Map<string, LaneState>;
  links: StageLink[];
  peerById: Map<string, PeerLink>;
  tones: Map<string, Tone>;
}): void {
  const loop = useRef<StreakLoop | null>(null);
  const theme = useTheme((s) => s.resolved);

  useEffect(() => {
    if (!canvas.current) return;
    const created = createStreakLoop(canvas.current);
    loop.current = created;
    return () => {
      created.stop();
      loop.current = null;
    };
  }, [canvas]);
  useEffect(() => {
    loop.current?.resize(layout.width, layout.height, ratio);
  }, [layout.width, layout.height, ratio]);
  useEffect(() => {
    loop.current?.setLinks([...layout.links, ...layout.peers]);
  }, [layout]);
  useEffect(() => {
    const toneOf = new Map(links.map((l) => [l.geo.id, l.tone]));
    loop.current?.setStates(states, (id, level, direction) =>
      resolveColor(streakTone(id, level, direction, toneOf, peerById, tones), theme),
    );
  }, [states, links, peerById, tones, theme]);
}
