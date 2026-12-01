// The preset language for the code editor: colours, completion, Shift+Alt+F.
import { type Completion, type CompletionSource, pickedCompletion } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { type EditorView, keymap } from '@codemirror/view';
import { completion } from '@/components/code/keys';
import { toneField } from '@/components/code/tones';
import { accept } from './editor';
import { formatEdit, presetCompletion, presetRanges } from './presetCode';

/** What may be typed at the cursor; a pick replaces the whole word and moves the cursor in one change (#189). */
const presetSource: CompletionSource = (ctx) => {
  const result = presetCompletion(ctx.state.doc.toString(), ctx.pos);
  if (!result) return null;
  return {
    from: result.from,
    to: result.to,
    filter: false,
    options: result.options.map((o): Completion => ({
      label: o.label,
      detail: o.detail,
      apply: (view, picked, from, to) => {
        const source = view.state.doc.toString();
        const next = accept({ source, completion: { from, to, items: [] }, label: o.label });
        // `accept` replaced the word from `from` (its rest after the cursor included) with the label
        const replaced = source.length - next.source.length + o.label.length;
        view.dispatch({
          changes: { from, to: from + replaced, insert: o.label },
          selection: { anchor: next.cursor },
          scrollIntoView: true,
          annotations: pickedCompletion.of(picked),
          userEvent: 'input.complete',
        });
      },
    })),
  };
};

/** Formats the editor's preset as one undoable change, the cursor on the same statement; false when there is nothing to do. */
export const formatPreset = (view: EditorView): boolean => {
  if (view.state.readOnly) return false;
  const edit = formatEdit(view.state.doc.toString(), view.state.selection.main.head);
  if (!edit) return false;
  view.dispatch({
    changes: edit.changes,
    selection: { anchor: edit.cursor },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  return true;
};

// Shift+Alt+F is taken even when the source is already formatted, so that the browser does nothing with it
const FORMAT = keymap.of([
  {
    key: 'Shift-Alt-f',
    run: (view) => {
      formatPreset(view);
      return true;
    },
  },
]);

const COLOURS = toneField(presetRanges);

/** The preset field's extension; read-only, colours alone. */
export const presetLanguage = (readOnly: boolean): Extension =>
  readOnly ? COLOURS : [COLOURS, completion(presetSource), FORMAT];
