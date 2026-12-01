// The preset language for the code editor: colours, completion, what a word is on hover, Shift+Alt+F.
import type { Completion, CompletionSource } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { type EditorView, hoverTooltip } from '@codemirror/view';
import { describeFlag, type FlagCatalog, flagOf } from '@llama-webui/shared';
import { completion, formatKey, pickSpec } from '@/components/code/keys';
import { toneField } from '@/components/code/tones';
import { acceptEdit, formatEdit, presetCompletion, presetHover, presetRanges } from './presetCode';

/**
 * What may be typed at the cursor, everything the place takes when asked for (Ctrl+Space, Alt+I); a pick replaces the
 * whole word and moves the cursor in one change (#189).
 */
const presetSource =
  (help: FlagHelp): CompletionSource =>
  (ctx) => {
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
        const info = [o.doc, o.flag === undefined ? null : help(o.flag)].filter((part) => part != null);
        if (info.length > 0) option.info = info.join('\n\n');
        return option;
      }),
    };
  };

/** The help of a llama-server flag, as the arguments field shows it; null without a catalogue or for an unknown flag. */
type FlagHelp = (flag: string) => string | null;
const flagHelp =
  (catalog: FlagCatalog | null): FlagHelp =>
  (flag) => {
    const known = catalog === null ? undefined : flagOf(catalog, flag);
    return known ? describeFlag(known) : null;
  };

/** A doc sentence as text, its `code` spans as code: never HTML. */
const sentence = (text: string): HTMLElement => {
  const p = document.createElement('p');
  text.split('`').forEach((part, i) => {
    if (i % 2 === 0) p.append(part);
    else {
      const code = document.createElement('code');
      code.textContent = part;
      p.append(code);
    }
  });
  return p;
};

/** What the word under the pointer is: its title in code, its doc, the help of the flag it stands for. */
const presetHoverTooltip = (help: FlagHelp) =>
  hoverTooltip((view, pos, side) => {
    const hover = presetHover(view.state.doc.toString(), pos, help, side);
    if (!hover) return null;
    return {
      pos: hover.from,
      end: hover.to,
      above: true,
      create: () => {
        const dom = document.createElement('div');
        dom.className = 'cm-preset-hover';
        const title = document.createElement('code');
        title.className = 'cm-hover-title';
        title.textContent = hover.title;
        dom.append(title);
        if (hover.doc !== null) dom.append(sentence(hover.doc));
        if (hover.help !== null) {
          const p = document.createElement('p');
          p.className = 'cm-hover-help';
          p.textContent = hover.help;
          dom.append(p);
        }
        return { dom };
      },
    };
  });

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

/** The preset field's extension; read-only, colours and hover alone (no completion, no Format). */
export const presetLanguage = (readOnly: boolean, catalog: FlagCatalog | null): Extension => {
  const help = flagHelp(catalog);
  const hover = presetHoverTooltip(help);
  return readOnly ? [COLOURS, hover] : [COLOURS, completion(presetSource(help)), FORMAT, hover];
};
