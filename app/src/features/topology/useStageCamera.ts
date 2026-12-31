import {
  type FocusEvent as ReactFocusEvent,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { type Camera, fitCamera, isDrag, panBy, resolveCamera, reveal, type Size, wheelFactor, zoomAt } from './camera';
import { detailPopover } from './detailPopover';
import { layerTooltip } from './layerTooltip';

/** The stage's camera and the gestures that move it: the wheel, a drag, keyboard focus, the zoom buttons. */
export interface StageCamera {
  frame: RefObject<HTMLDivElement | null>;
  /** The frame's size; null until measured. */
  room: Size | null;
  camera: Camera;
  fit: Camera;
  /** What someone zoomed or moved to; null: the whole drawing. */
  chosen: Camera | null;
  dragging: boolean;
  /** Zooms around the frame's center. */
  zoom: (factor: number) => void;
  reset: () => void;
  /** Spread on the frame's div. */
  frameProps: Pick<
    HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClickCapture' | 'onFocus'
  >;
}

/** The details and tooltips stand beside a block that is about to move. */
function closePopovers() {
  detailPopover.close();
  layerTooltip.close();
}

/** `natural`: the drawing's size before any scale. */
export function useStageCamera(natural: Size): StageCamera {
  const frame = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<Size | null>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) setRoom({ w: box.width, h: box.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // What someone zoomed or moved to; null shows the whole drawing, whatever the size of the frame
  const [chosen, setChosen] = useState<Camera | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  const camera = resolveCamera(chosen, room ?? { w: 0, h: 0 }, natural);
  const fit = fitCamera(room ?? { w: 0, h: 0 }, natural);

  /** Zooms around a point of the frame, its center by default. */
  const zoom = (factor: number, at?: { x: number; y: number }) => {
    if (!room) return;
    closePopovers();
    const next = zoomAt(camera, factor, at ?? { x: room.w / 2, y: room.h / 2 }, room, natural);
    setChosen(next.scale <= fit.scale ? null : next);
  };
  const onWheel = useEffectEvent((event: WheelEvent) => {
    const el = frame.current;
    if (!el) return;
    // The wheel zooms here: it does not scroll the page under the drawing
    event.preventDefault();
    // A sideways swipe is not a zoom
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const box = el.getBoundingClientRect();
    zoom(wheelFactor(event.deltaY, event.deltaMode === WheelEvent.DOM_DELTA_LINE, event.ctrlKey), {
      x: event.clientX - box.left,
      y: event.clientY - box.top,
    });
  });
  // React's wheel listener is passive: it cannot keep the page from scrolling
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const listener = (event: WheelEvent) => onWheel(event);
    el.addEventListener('wheel', listener, { passive: false });
    return () => el.removeEventListener('wheel', listener);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId || !room) return;
    if (!d.moved && (event.buttons & 1) === 0) {
      // Released outside the frame, before it was a drag: the frame did not hold the pointer and was not told
      drag.current = null;
      return;
    }
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (!d.moved) {
      if (!isDrag(dx, dy)) return;
      d.moved = true;
      // From here the press is a drag: the frame keeps the pointer, and the block under it gets no click
      event.currentTarget.setPointerCapture(event.pointerId);
      closePopovers();
      setDragging(true);
    }
    d.x = event.clientX;
    d.y = event.clientY;
    setChosen(panBy(camera, dx, dy, room, natural));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (!d.moved) return;
    setDragging(false);
    // The click that follows a drag is not one: it is dropped, and so is the mark if no click comes
    dragged.current = true;
    setTimeout(() => {
      dragged.current = false;
    }, 0);
  };
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const onFocus = (event: ReactFocusEvent<HTMLDivElement>) => {
    // A block reached with the keyboard comes into view; one clicked is already under the pointer
    const el = frame.current;
    if (!el || !room || !event.target.matches(':focus-visible')) return;
    const box = el.getBoundingClientRect();
    const block = event.target.getBoundingClientRect();
    const rect = { x: block.left - box.left, y: block.top - box.top, w: block.width, h: block.height };
    const next = reveal(camera, rect, room, natural);
    if (next !== camera) setChosen(next);
  };

  return {
    frame,
    room,
    camera,
    fit,
    chosen,
    dragging,
    zoom: (factor) => zoom(factor),
    reset: () => {
      closePopovers();
      setChosen(null);
    },
    frameProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onClickCapture,
      onFocus,
    },
  };
}
