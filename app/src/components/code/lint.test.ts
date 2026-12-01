import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { showTooltip } from '@codemirror/view';
import { assert, describe, it } from 'vitest';
import { cursorDiagnostics, setCursorFocus, toCmDiagnostics } from './lint';

describe('toCmDiagnostics', () => {
  it('diagnostics past the end are clamped, never thrown (#176)', () => {
    const [inside, past] = toCmDiagnostics(
      [
        { from: 8, to: 20, severity: 'error', message: 'x' },
        { from: 30, to: 40, severity: 'warning', message: 'y' },
      ],
      10,
    );
    assert.deepInclude(inside, { from: 8, to: 10, severity: 'error', message: 'x' });
    assert.deepInclude(past, { from: 10, to: 10, severity: 'warning', message: 'y' });
  });
});

describe('cursorDiagnostics', () => {
  const lintTooltips = (state: EditorState) => state.facet(showTooltip).filter((t) => t !== null);
  const start = () => {
    let state = EditorState.create({ doc: '--nope 1', extensions: [cursorDiagnostics] });
    state = state.update(
      setDiagnostics(state, [{ from: 0, to: 6, severity: 'warning', message: 'Unknown to this llama-server' }]),
    ).state;
    return state.update({ effects: setCursorFocus.of(true) }).state;
  };

  it('the message under the cursor is shown when the cursor moves into it, not while typing (#189)', () => {
    const typed = start().update({
      changes: { from: 6, insert: 'x' },
      selection: { anchor: 7 },
      userEvent: 'input.type',
    }).state;
    assert.lengthOf(lintTooltips(typed), 0);
    const moved = typed.update({ selection: { anchor: 3 } }).state;
    assert.lengthOf(lintTooltips(moved), 1);
  });

  it('no message without the focus', () => {
    const blurred = start()
      .update({ selection: { anchor: 3 } })
      .state.update({ effects: setCursorFocus.of(false) }).state;
    assert.lengthOf(lintTooltips(blurred), 0);
  });
});
