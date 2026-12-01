// Without CodeMirror: what a code field shows while its editor loads.
import type { CSSProperties } from 'react';
import { codeBox } from './box';
import { type CodeSize, SCROLLER_SIZE, sizeOf } from './size';

interface CodePlaceholderProps {
  value: string;
  placeholder?: string | undefined;
  rows?: number | undefined;
  fixed?: boolean | undefined;
  maxRows?: number | undefined;
  invalid?: boolean | undefined;
}

/** A code field while its editor loads: its text, uncoloured, in the same box and at the same height. */
export function CodePlaceholder({
  value,
  placeholder,
  rows,
  fixed = false,
  maxRows,
  invalid = false,
}: CodePlaceholderProps) {
  const size: CSSProperties & CodeSize = sizeOf({ rows, fixed, maxRows });
  return (
    <div aria-busy="true" data-invalid={invalid ? '' : undefined} style={size} className={codeBox()}>
      <div style={SCROLLER_SIZE} className="overflow-hidden px-2.5 py-2 wrap-break-word whitespace-pre-wrap">
        {value === '' ? <span className="text-muted-foreground">{placeholder}</span> : value}
      </div>
    </div>
  );
}
