import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { assert, describe, it } from 'vitest';
import { readOnlyOf } from './readOnly';

describe('readOnlyOf', () => {
  it('a read-only field refuses edits but stays reachable by keyboard', () => {
    const state = EditorState.create({ doc: 'ub = 1', extensions: readOnlyOf(true) });
    assert.isTrue(state.readOnly);
    // contenteditable stays true: the field takes the focus, the cursor and the selection
    assert.isTrue(state.facet(EditorView.editable));
  });

  it('an editable field takes edits', () => {
    const state = EditorState.create({ doc: 'ub = 1', extensions: readOnlyOf(false) });
    assert.isFalse(state.readOnly);
    assert.isTrue(state.facet(EditorView.editable));
  });
});
