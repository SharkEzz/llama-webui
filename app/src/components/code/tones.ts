import { type Extension, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { Tone, ToneRange } from './ranges';

// The theme's colours, as utility classes (the code fields' colours before CodeMirror)
const TONE_CLASS: Record<Tone, string> = {
  keyword: 'text-tone-blue',
  target: 'text-tone-teal',
  string: 'text-success',
  number: 'text-tone-amber',
  builtin: 'text-primary',
  root: 'text-tone-rose',
  comment: 'text-muted-foreground italic',
  flag: 'text-tone-blue',
  refused: 'text-tone-rose',
  unknown: 'text-tone-amber',
  value: 'text-foreground/85',
  envKey: 'text-tone-teal',
  envEq: 'text-muted-foreground',
  envBad: 'text-tone-rose',
};

const MARKS = new Map<Tone, Decoration>();
const markOf = (tone: Tone): Decoration => {
  let mark = MARKS.get(tone);
  if (!mark) MARKS.set(tone, (mark = Decoration.mark({ class: TONE_CLASS[tone] })));
  return mark;
};

/** The ranges as decorations (empty ones dropped, any order). */
export const toneDecorations = (ranges: ReadonlyArray<ToneRange>): DecorationSet =>
  Decoration.set(
    ranges.filter((r) => r.to > r.from).map((r) => markOf(r.tone).range(r.from, r.to)),
    true,
  );

/** Colours computed from the whole text, again at each change of it. */
export const toneField = (compute: (text: string) => ReadonlyArray<ToneRange>): Extension =>
  StateField.define<DecorationSet>({
    create: (state) => toneDecorations(compute(state.doc.toString())),
    update: (deco, tr) => (tr.docChanged ? toneDecorations(compute(tr.newDoc.toString())) : deco),
    provide: (field) => EditorView.decorations.from(field),
  });
