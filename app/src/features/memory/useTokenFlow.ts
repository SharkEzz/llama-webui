import { type RefObject, useEffect, useEffectEvent } from 'react';
import { create } from 'zustand';
import { resolveColor } from '@/features/topology/themeColors';
import { useTheme } from '@/lib/theme';
import { drawFlow, type Visit } from './flow';

/** Where the token is, in steps of the graph; null until it was shown once. Written at most every `REPORT_MS`. */
export const useToken = create<{ position: number | null }>()(() => ({ position: null }));

const FLOW_FPS = 20;
const REPORT_MS = 100;
/** A longer frame (a hidden tab) does not make the token jump. */
const MAX_FRAME_MS = 100;

/** What is used of a canvas. */
interface Surface {
  width: number;
  height: number;
  getContext: (type: '2d') => CanvasRenderingContext2D | null;
}

interface FlowDrawing {
  visits: readonly Visit[];
  width: number;
  height: number;
  /** The color of the light. */
  ink: string;
}

/**
 * Draws the token on `canvas`: moving when `stepsIn` tells how many steps it makes in a frame of so many ms, else where
 * `useToken` says it is. Returns what stops it.
 */
export function followToken(
  canvas: Surface,
  { visits, width, height, ink }: FlowDrawing,
  stepsIn: ((ms: number) => number) | null,
): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const draw = (position: number | null) => {
    if (position !== null) drawFlow(ctx, { visits, position, ink, width, height, ratio });
  };

  const start = useToken.getState().position;
  if (stepsIn === null || visits.length === 0) {
    draw(start);
    return useToken.subscribe((s) => draw(s.position));
  }
  let position = start ?? 0;
  let before = performance.now();
  let reported = 0;
  // The slider moves the token too: its last place is the one kept at the end.
  const unfollow = useToken.subscribe((s) => {
    position = s.position ?? position;
  });
  const tick = () => {
    const now = performance.now();
    position = (position + stepsIn(Math.min(MAX_FRAME_MS, now - before))) % visits.length;
    before = now;
    draw(position);
    if (now - reported >= REPORT_MS) {
      reported = now;
      useToken.setState({ position });
    }
  };
  draw(position);
  const timer = setInterval(tick, 1000 / FLOW_FPS);
  return () => {
    clearInterval(timer);
    unfollow();
    useToken.setState({ position });
  };
}

/** Draws the token on `canvas`, a pass every `passMs` while `running`. */
export function useTokenFlow({
  canvas,
  visits,
  width,
  height,
  passMs,
  running,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  visits: readonly Visit[];
  width: number;
  height: number;
  passMs: number;
  running: boolean;
}): void {
  const theme = useTheme((s) => s.resolved);
  // The measured rate changes with each sample: the token changes pace without starting again.
  const stepsIn = useEffectEvent((ms: number) => (visits.length * ms) / passMs);

  useEffect(() => {
    if (!canvas.current || width === 0) return;
    const ink = resolveColor('var(--foreground)', theme);
    return followToken(canvas.current, { visits, width, height, ink }, running ? (ms) => stepsIn(ms) : null);
  }, [canvas, visits, width, height, running, theme]);
}
