import { useRef } from 'react';

/** The column of the open question: sticky beside the list, a margin above it when it is scrolled to below the list. */
export const OPEN_QUESTION = 'min-w-0 scroll-mt-4 lg:sticky lg:top-4';

/** Side by side from the `lg` breakpoint: the list and what it opens are both in view. */
const SIDE_BY_SIDE = '(min-width: 64rem)';

/**
 * A ref for what a list opens, and `reveal` to bring it into view after a click when it sits below the list (one column):
 * side by side it is in view already.
 */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const reveal = () => {
    if (window.matchMedia(SIDE_BY_SIDE).matches) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  };
  return [ref, reveal] as const;
}
