import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  type CompletionSource,
  completionStatus,
  moveCompletionSelection,
  selectedCompletionIndex,
} from '@codemirror/autocomplete';
import { type Extension, Prec } from '@codemirror/state';
import { type Command, keymap } from '@codemirror/view';

// Tab picks the selected item, or the first one; Enter picks only once an arrow chose one (`selectOnOpen: false`), else
// it is a new line; Escape closes the list without reaching the panel around the field.
const pick: Command = (view) => {
  if (completionStatus(view.state) !== 'active') return false;
  if (selectedCompletionIndex(view.state) === null) moveCompletionSelection(true)(view);
  return acceptCompletion(view);
};

const KEYS = Prec.highest(
  keymap.of([
    { key: 'Tab', run: pick },
    { key: 'Escape', run: closeCompletion, stopPropagation: true },
  ]),
);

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
