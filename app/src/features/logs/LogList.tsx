import { useVirtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useEffect, useRef } from 'react';

/** How far from its end the list still counts as at the end. */
const SLACK_PX = 40;
const ROW_PX = 20;

/**
 * A scrolling list of lines, only those in view rendered, that stays on its last line while `follow` is on. Scrolling
 * up turns `follow` off, reaching the end turns it on again (`onFollow`).
 */
export function LogList<T extends { readonly seq: number }>({
  lines,
  render,
  follow,
  onFollow,
  label,
  className,
  empty,
}: {
  lines: ReadonlyArray<T>;
  render: (line: T) => ReactNode;
  follow: boolean;
  onFollow: (follow: boolean) => void;
  label: string;
  className: string;
  /** Shown in place of the list without a line. */
  empty?: ReactNode;
}) {
  const scroller = useRef<HTMLElement>(null);
  /** The user is scrolling: a change of the content, which moves the end away, must not stop the following. */
  const userScroll = useRef(false);

  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual is the virtualizer of choice; nothing memoizes what it returns
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_PX,
    overscan: 20,
    getItemKey: (i) => lines[i]!.seq,
  });

  useEffect(() => {
    if (follow) userScroll.current = false;
  }, [follow]);

  // The number of the last line, not only their count: a full buffer drops a line for each new one.
  const last = lines.at(-1)?.seq;
  useEffect(() => {
    if (follow && last !== undefined) virtualizer.scrollToIndex(lines.length - 1, { align: 'end' });
  }, [follow, last, lines.length, virtualizer]);

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the handlers only tell a scroll by the user from one by the page
    <section
      ref={scroller}
      aria-label={label}
      className={className}
      onWheel={(e) => {
        if (e.deltaY < 0) userScroll.current = true;
      }}
      onPointerDown={() => (userScroll.current = true)}
      onPointerUp={() => (userScroll.current = false)}
      onKeyDown={(e) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) userScroll.current = true;
      }}
      onScroll={(e) => {
        const el = e.currentTarget;
        const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < SLACK_PX;
        if (atEnd) {
          userScroll.current = false;
          if (!follow) onFollow(true);
        } else if (follow && userScroll.current) onFollow(false);
      }}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scrolling area must be reachable from the keyboard
      tabIndex={0}
    >
      {lines.length === 0 && empty !== undefined ? (
        empty
      ) : (
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${v.start}px)` }}
            >
              {render(lines[v.index]!)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
