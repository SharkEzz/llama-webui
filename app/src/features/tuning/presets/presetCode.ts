// What the code editor shows of a preset, as pure functions of its source.
import { complete, formatSource, marks } from '@llama-webui/presets';
import type { Diagnostic } from '@llama-webui/shared';
import type { CodeDiagnostic, ToneRange } from '@/components/code/ranges';
import { offsetOf } from './editor';

/** The language's diagnostics at their offsets, each over one character at least (an empty span is a place). */
export const presetToCode = (source: string, diagnostics: ReadonlyArray<Diagnostic>): CodeDiagnostic[] =>
  diagnostics.map((d) => {
    const from = offsetOf(source, d);
    return {
      from,
      to: Math.min(from + Math.max(d.length, 1), source.length),
      severity: d.severity,
      message: d.message,
    };
  });

/** The source's colours, as the language reads it: one range per mark, of its kind. */
export const presetRanges = (source: string): ToneRange[] =>
  marks(source).map((m) => ({ from: m.from, to: m.to, tone: m.kind }));

/**
 * What may be typed at `pos`: only while a word is typed or right after a dot, and not when the word typed is already
 * the only item.
 */
export const presetCompletion = (
  source: string,
  pos: number,
): { from: number; to: number; options: { label: string; detail: string }[] } | null => {
  const completion = complete({ source, offset: pos });
  const typed = source.slice(completion.from, completion.to);
  if (typed === '' && source[pos - 1] !== '.') return null;
  const [only, ...others] = completion.items;
  if (!only || (others.length === 0 && only.label === typed)) return null;
  return {
    from: completion.from,
    to: completion.to,
    options: completion.items.map((i) => ({ label: i.label, detail: i.detail })),
  };
};

const isBlank = (line: string) => line.trim() === '';

/** The offset of each line of `text` that is not blank. */
const statementStarts = (text: string): number[] => {
  const starts: number[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    if (!isBlank(line)) starts.push(start);
    start += line.length + 1;
  }
  return starts;
};

/**
 * The source in the language's style, as one change of the whole text, and where the cursor goes: the start of the
 * line that holds the same statement (formatting only removes blank lines, so the k-th line that is not blank stays
 * the k-th), the next one from a blank line, or the end. Null when the source is already formatted.
 */
export const formatEdit = (
  source: string,
  cursor: number,
): { changes: { from: 0; to: number; insert: string }; cursor: number } | null => {
  const formatted = formatSource(source);
  if (formatted === source) return null;
  const lineStart = source.lastIndexOf('\n', cursor - 1) + 1;
  const before = statementStarts(source).filter((s) => s < lineStart).length;
  return {
    changes: { from: 0, to: source.length, insert: formatted },
    cursor: statementStarts(formatted)[before] ?? formatted.length,
  };
};
