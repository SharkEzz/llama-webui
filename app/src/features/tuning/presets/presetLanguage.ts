// The preset language for the code editor: colours, completion, Shift+Alt+F.
import type { Completion, CompletionSource } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { completion, formatKey, pickSpec } from '@/components/code/keys';
import { toneField } from '@/components/code/tones';
import { acceptEdit, formatEdit, presetCompletion, presetRanges } from './presetCode';

/**
 * What may be typed at the cursor, everything the place takes when asked for (Ctrl+Space, Alt+I); a pick replaces the
 * whole word and moves the cursor in one change (#189).
 */
const presetSource: CompletionSource = (ctx) => {
  const result = presetCompletion(ctx.state.doc.toString(), ctx.pos, ctx.explicit);
  if (!result) return null;
  return {
    from: result.from,
    to: result.to,
    filter: false,
    options: result.options.map((o): Completion => {
      const option: Completion = {
        label: o.label,
        detail: o.detail,
        apply: (view, picked, from, to) =>
          view.dispatch(pickSpec(acceptEdit(view.state.doc.toString(), from, to, o.label), picked)),
      };
      if (o.doc !== undefined) option.info = o.doc;
      return option;
    }),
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

const FORMAT = formatKey(formatPreset);

const COLOURS = toneField(presetRanges);

/** The preset field's extension; read-only, colours alone. */
export const presetLanguage = (readOnly: boolean): Extension =>
  readOnly ? COLOURS : [COLOURS, completion(presetSource), FORMAT];
