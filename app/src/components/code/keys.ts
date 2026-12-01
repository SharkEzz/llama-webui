import {
  acceptCompletion,
  autocompletion,
  closeBracketsKeymap,
  closeCompletion,
  type Completion,
  type CompletionSource,
  completionStatus,
  moveCompletionSelection,
  pickedCompletion,
  selectedCompletionIndex,
  startCompletion,
} from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap } from '@codemirror/commands';
import { type ChangeSpec, type Extension, Prec, type TransactionSpec } from '@codemirror/state';
import { type Command, EditorView, type KeyBinding, keymap } from '@codemirror/view';

/**
 * The editing keys: CodeMirror's, without its Escape, which only shrinks a selection to the cursor. Escape reaches the
 * panel around the field in one press, as from a textarea (after a click in a problems list, say).
 */
export const EDITING_KEYS: ReadonlyArray<KeyBinding> = [
  ...closeBracketsKeymap,
  ...defaultKeymap.filter((binding) => binding.key !== 'Escape'),
  ...historyKeymap,
];

// Tab picks the selected item, or the first one; Enter picks only once an arrow chose one (`selectOnOpen: false`), else
// it is a new line; Escape closes the list without reaching the panel around the field.
const pick: Command = (view) => {
  if (completionStatus(view.state) !== 'active') return false;
  if (selectedCompletionIndex(view.state) === null) moveCompletionSelection(true)(view);
  return acceptCompletion(view);
};

/**
 * Alt+I opens the list on every platform, beside CodeMirror's Ctrl+Space: the system often takes Ctrl+Space (the input
 * source on macOS, ibus or fcitx on Linux), and CodeMirror binds Alt+I on macOS only.
 */
export const OPEN_COMPLETION_KEYS: ReadonlyArray<KeyBinding> = [{ key: 'Alt-i', run: startCompletion }];
/** The keys that open the list, as a field's hint names them. */
export const COMPLETION_KEYS_HINT = 'Ctrl+Space or Alt+I';

const KEYS = Prec.highest(
  keymap.of([
    { key: 'Tab', run: pick },
    { key: 'Escape', run: closeCompletion, stopPropagation: true },
    ...OPEN_COMPLETION_KEYS,
  ]),
);

/** A completion's pick as one transaction, text and cursor together (#189), marked as that pick. */
export const pickSpec = (edit: { changes: ChangeSpec; cursor: number }, picked: Completion): TransactionSpec => ({
  changes: edit.changes,
  selection: { anchor: edit.cursor },
  scrollIntoView: true,
  annotations: pickedCompletion.of(picked),
  userEvent: 'input.complete',
});

/** Completion from these sources (synchronous: the list opens at the keystroke), with the code fields' keys. */
export const completion = (...sources: ReadonlyArray<CompletionSource>): Extension => [
  KEYS,
  autocompletion({
    override: [...sources],
    selectOnOpen: false,
    activateOnTyping: true,
    icons: false,
    interactionDelay: 0,
    activateOnTypingDelay: 0,
  }),
];

type KeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;

/**
 * Shift+Alt+F, read from the character when it is a letter, else from the physical key: on macOS Alt makes the key type
 * another character (Ï), which a keymap's `Shift-Alt-f` never matches.
 */
export const isFormatKey = (e: KeyEvent): boolean =>
  e.altKey &&
  e.shiftKey &&
  !e.ctrlKey &&
  !e.metaKey &&
  (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'f' : e.code === 'KeyF');

/** Shift+Alt+F runs `format`; the key is taken even when there is nothing to format (no character typed, no browser action). */
export const formatKey = (format: (view: EditorView) => void): Extension =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (!isFormatKey(event)) return false;
        event.preventDefault();
        format(view);
        return true;
      },
    }),
  );
