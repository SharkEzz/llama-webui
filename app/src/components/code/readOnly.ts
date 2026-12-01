import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * A read-only field refuses edits (`aria-readonly`) but stays editable for the DOM: it takes the focus, a cursor and a
 * selection from the keyboard, and the message of a problem under the cursor.
 */
export const readOnlyOf = (readOnly: boolean): Extension => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(true),
];
