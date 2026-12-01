/** A code field's height, as the variables its theme reads on the scroller (which the resize handle then overrides). */
export interface CodeSize {
  '--code-height'?: string;
  '--code-max-height'?: string;
}

// A line is `leading-5`; the content has 0.5rem of padding above and below
const lines = (n: number) => `calc(${n} * 1.25rem + 1rem)`;

/** The scroller's height from the variables of `sizeOf`, or the text's; two lines at least. */
export const SCROLLER_SIZE = {
  height: 'var(--code-height, auto)',
  minHeight: lines(2),
  maxHeight: 'var(--code-max-height, none)',
} as const;

/** `rows` lines of height when `fixed`, else the text's; never more than `maxRows` lines, the rest scrolls. */
export const sizeOf = ({
  rows,
  fixed,
  maxRows,
}: {
  rows?: number | undefined;
  fixed: boolean;
  maxRows?: number | undefined;
}): CodeSize => {
  const size: CodeSize = {};
  if (fixed && rows !== undefined) size['--code-height'] = lines(rows);
  if (maxRows !== undefined) size['--code-max-height'] = lines(maxRows);
  return size;
};
