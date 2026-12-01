import { type MarkKind, marks } from '@llama-webui/presets';
import type { Diagnostic } from '@llama-webui/shared';
import type { ReactNode } from 'react';
import { offsetOf } from './editor';

const TONE: Record<MarkKind, string> = {
  keyword: 'text-tone-blue',
  target: 'text-tone-teal',
  string: 'text-success',
  number: 'text-tone-amber',
  builtin: 'text-primary',
  root: 'text-tone-rose',
  comment: 'text-muted-foreground italic',
};

const UNDERLINE = {
  error: 'underline decoration-wavy decoration-destructive underline-offset-2',
  warning: 'underline decoration-wavy decoration-tone-amber underline-offset-2',
} as const;

interface Span {
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

/** The class of each position of `[from, to)` a span covers, the last span written winning. */
const classAt = (spans: ReadonlyArray<Span>, at: number): string | undefined =>
  spans.findLast((s) => s.from <= at && at < s.to)?.className;

/**
 * A preset's source as an editor shows it: the same characters in the same order, each mark in its tone, each
 * diagnostic's span underlined (an error in the destructive colour, a warning in amber); with `caret`, an empty
 * `[data-caret]` element at that offset, where the completion list is placed.
 */
export function highlightPreset(source: string, diagnostics: ReadonlyArray<Diagnostic>, caret?: number): ReactNode {
  const tones: ReadonlyArray<Span> = marks(source).map((m) => ({ from: m.from, to: m.to, className: TONE[m.kind] }));
  // Warnings first: an error over a warning wins
  const lines: ReadonlyArray<Span> = diagnostics
    .toSorted((a, b) => (a.severity === b.severity ? 0 : a.severity === 'warning' ? -1 : 1))
    .map((d) => {
      const from = offsetOf(source, d);
      return { from, to: Math.min(from + Math.max(d.length, 1), source.length), className: UNDERLINE[d.severity] };
    });
  const cuts = new Set([
    0,
    source.length,
    ...tones.flatMap((s) => [s.from, s.to]),
    ...lines.flatMap((s) => [s.from, s.to]),
  ]);
  if (caret !== undefined) cuts.add(Math.min(Math.max(caret, 0), source.length));
  const at = [...cuts].filter((c) => c >= 0 && c <= source.length).toSorted((a, b) => a - b);

  const out: Array<ReactNode> = [];
  let text = '';
  let className = '';
  const flush = () => {
    if (text === '') return;
    out.push(
      className === '' ? (
        text
      ) : (
        <span key={out.length} className={className}>
          {text}
        </span>
      ),
    );
    text = '';
  };
  for (let i = 0; i < at.length; i++) {
    const from = at[i]!;
    if (from === caret) {
      flush();
      out.push(<span key={out.length} data-caret />);
    }
    const to = at[i + 1];
    if (to === undefined) break;
    const next = [classAt(tones, from), classAt(lines, from)].filter(Boolean).join(' ');
    if (next !== className) flush();
    className = next;
    text += source.slice(from, to);
  }
  flush();
  return out;
}
