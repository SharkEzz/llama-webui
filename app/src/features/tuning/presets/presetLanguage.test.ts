import { EditorState } from '@codemirror/state';
import { assert, describe, it } from 'vitest';
import { hoverHides, presetLanguage, setPresetValues } from './presetLanguage';

describe('presetLanguage', () => {
  const state = EditorState.create({ doc: 'preset "x"\nub = 1', extensions: presetLanguage(false, null) });

  it('an open hover closes when the source or the values change, not when the cursor moves (#193)', () => {
    assert.isTrue(hoverHides(state.update({ changes: { from: 16, to: 17, insert: '2' } })));
    assert.isTrue(hoverHides(state.update({ effects: setPresetValues.of(null) })));
    assert.isFalse(hoverHides(state.update({ selection: { anchor: 1 } })));
  });
});
