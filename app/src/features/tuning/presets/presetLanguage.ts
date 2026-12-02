// The preset language for the code editor: colours, completion, what a word is on hover, Shift+Alt+F.
import type { Completion, CompletionSource } from '@codemirror/autocomplete';
import { type Extension, StateEffect, StateField, type Transaction } from '@codemirror/state';
import { type EditorView, hoverTooltip } from '@codemirror/view';
import { describeFlag, type FlagCatalog, flagOf } from '@llama-webui/shared';
import { completion, formatKey, pickSpec } from '@/components/code/keys';
import { toneField } from '@/components/code/tones';
import {
  acceptEdit,
  formatEdit,
  type HoverValue,
  presetCompletion,
  presetHover,
  presetRanges,
  type PresetValues,
} from './presetCode';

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

/**
 * The line of a hover that tells the value on this machine, why it fails, that the statement's `when` does not hold
 * here, or that it waits for the estimate.
 */
const valueLine = (value: HoverValue): HTMLElement => {
  const p = document.createElement('p');
  if (value.kind === 'failed') {
    p.className = 'cm-hover-failed';
    p.textContent = value.message;
    return p;
  }
  p.className = 'cm-hover-value';
  if (value.kind === 'evaluating') {
    p.textContent = 'evaluating…';
    return p;
  }
  if (value.kind === 'unset') {
    p.textContent = 'Not set on this machine';
    return p;
  }
  const code = document.createElement('code');
  code.textContent = value.text;
  p.append('On this machine: ', code);
  if (value.bytes !== null) p.append(` (${value.bytes})`);
  return p;
};

/** Gives the editor what the last evaluation read (`PresetCodeEditor`, at each evaluation). */
export const setPresetValues = StateEffect.define<PresetValues | null>();

/** What the last evaluation read, for the value a hover shows: none until one is given (the import preview). */
const VALUES = StateField.define<PresetValues | null>({
  create: () => null,
  update: (values, tr) => tr.effects.reduce((v, e) => (e.is(setPresetValues) ? e.value : v), values),
});

/**
 * Whether an open hover closes: when the source changes (what it shows was of the text before) or new values arrive (a
 * value of the previous evaluation, or "evaluating…"), never kept up to date in place.
 */
export const hoverHides = (tr: Transaction): boolean => tr.docChanged || tr.effects.some((e) => e.is(setPresetValues));

/** What the word under the pointer is: its title in code, its value on this machine, its doc, its flag's help. */
const presetHoverTooltip = (help: FlagHelp) =>
  hoverTooltip(
    (view, pos, side) => {
      const values = view.state.field(VALUES, false) ?? null;
      const hover = presetHover(view.state.doc.toString(), pos, help, side, values);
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
          if (hover.value !== null) dom.append(valueLine(hover.value));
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
    },
    { hideOn: hoverHides },
  );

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

/**
 * The preset field's extension; read-only, colours and hover alone (no completion, no Format). The values a hover shows
 * are given by `setPresetValues`, kept across a change of the extension.
 */
export const presetLanguage = (readOnly: boolean, catalog: FlagCatalog | null): Extension => {
  const help = flagHelp(catalog);
  const hover = [VALUES, presetHoverTooltip(help)];
  return readOnly ? [COLOURS, hover] : [COLOURS, completion(presetSource(help)), FORMAT, hover];
};
