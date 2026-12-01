// The arguments field's language for the code editor: colours, flag completion, help on hover, Shift+Alt+F.
import { type Completion, type CompletionSource, pickedCompletion } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { hoverTooltip, keymap } from '@codemirror/view';
import type { FlagCatalog } from '@llama-webui/shared';
import { completion } from '@/components/code/keys';
import { toneField } from '@/components/code/tones';
import { acceptFlag, argsCompletion, argsRanges, flagHelpAt } from './argsCode';
import { formatArgs, parseArgs } from './argsText';

/** The flags the word at the cursor starts; a pick is one change, text and cursor together (#189). */
const flagSource =
  (catalog: FlagCatalog): CompletionSource =>
  (ctx) => {
    const result = argsCompletion(ctx.state.doc.toString(), ctx.pos, catalog);
    if (!result) return null;
    return {
      from: result.from,
      to: result.to,
      filter: false,
      options: result.options.map((o) => {
        const option: Completion = {
          label: o.label,
          detail: o.detail,
          apply: (view, picked, from, to) => {
            const { changes, cursor } = acceptFlag(view.state.doc.toString(), from, to, o.label);
            view.dispatch({
              changes,
              selection: { anchor: cursor },
              scrollIntoView: true,
              annotations: pickedCompletion.of(picked),
              userEvent: 'input.complete',
            });
          },
        };
        if (o.info) option.info = o.info;
        return option;
      }),
    };
  };

const flagHelp = (catalog: FlagCatalog) =>
  hoverTooltip((view, pos) => {
    const help = flagHelpAt(view.state.doc.toString(), pos, catalog);
    if (!help) return null;
    return {
      pos: help.from,
      end: help.to,
      above: true,
      create: () => {
        const dom = document.createElement('div');
        dom.textContent = help.text;
        return { dom };
      },
    };
  });

/** Shift+Alt+F: one flag per line with its values, when the text parses. */
const FORMAT = keymap.of([
  {
    key: 'Shift-Alt-f',
    run: (view) => {
      const text = view.state.doc.toString();
      const parsed = parseArgs(text);
      if (!Array.isArray(parsed)) return false;
      const next = formatArgs(parsed);
      if (next !== text)
        view.dispatch({ changes: { from: 0, to: text.length, insert: next }, userEvent: 'input.format' });
      return true;
    },
  },
]);

/** The arguments field's extension; without a catalogue, colours and Format only. */
export const argsLanguage = (catalog: FlagCatalog | null, refused: (arg: string) => boolean): Extension => [
  toneField((text) => argsRanges(text, { catalog, refused })),
  FORMAT,
  catalog ? [completion(flagSource(catalog)), flagHelp(catalog)] : [],
];
