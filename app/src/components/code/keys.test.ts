import { pickedCompletion, startCompletion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { assert, describe, it } from 'vitest';
import { COMPLETION_KEYS_HINT } from './hint';
import { EDITING_KEYS, isFormatKey, OPEN_COMPLETION_KEYS, pickSpec } from './keys';

const keys = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false };

describe('isFormatKey', () => {
  it.each([
    ['counts on Linux and Windows', { ...keys, key: 'F', code: 'KeyF' }, true],
    ['counts on macOS, where Alt types a character', { ...keys, key: 'Ï', code: 'KeyF' }, true],
    ['counts on a layout with F elsewhere', { ...keys, key: 'F', code: 'KeyU' }, true],
    ['does not count on a layout with another letter on the F key', { ...keys, key: 'U', code: 'KeyF' }, false],
    ['does not count without Shift', { ...keys, shiftKey: false, key: 'ƒ', code: 'KeyF' }, false],
    ['does not count with Ctrl', { ...keys, ctrlKey: true, key: 'F', code: 'KeyF' }, false],
    ['does not count with Cmd', { ...keys, metaKey: true, key: 'F', code: 'KeyF' }, false],
  ] as const)('Shift+Alt+F %s', (_, event, expected) => assert.strictEqual(isFormatKey(event), expected));
});

describe('EDITING_KEYS', () => {
  it('leave Escape to the panel around the field, even with a selection', () => {
    assert.isFalse(EDITING_KEYS.some((binding) => binding.key === 'Escape'));
  });

  it('keep undo, redo and the line keys', () => {
    const bound = EDITING_KEYS.map((binding) => binding.key);
    for (const key of ['Mod-z', 'Mod-y', 'Enter', 'Backspace']) assert.include(bound, key);
  });
});

describe('pickSpec', () => {
  it('a pick is one transaction: the text, the cursor, the picked item and its user event (#189)', () => {
    const state = EditorState.create({ doc: 'ub = coXunt + 1' });
    const picked = { label: 'count' };
    const tr = state.update(pickSpec({ changes: { from: 5, to: 11, insert: 'count' }, cursor: 10 }, picked));
    assert.strictEqual(tr.state.doc.toString(), 'ub = count + 1');
    assert.strictEqual(tr.state.selection.main.head, 10);
    assert.strictEqual(tr.annotation(pickedCompletion), picked);
    assert.isTrue(tr.isUserEvent('input.complete'));
    assert.isTrue(tr.scrollIntoView);
  });
});

describe('OPEN_COMPLETION_KEYS', () => {
  it('Alt+I opens the list on every platform (#193)', () => {
    const [altI] = OPEN_COMPLETION_KEYS;
    assert.strictEqual(altI?.key, 'Alt-i');
    assert.isUndefined(altI?.mac);
    assert.strictEqual(altI?.run, startCompletion);
    assert.strictEqual(COMPLETION_KEYS_HINT, 'Ctrl+Space or Alt+I');
  });
});
