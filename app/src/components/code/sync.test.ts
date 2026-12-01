import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { assert, describe, it } from 'vitest';
import { External, externalUpdate, LINE_SEPARATOR, pastedText } from './sync';

const stateOf = (doc: string, cursor: number) =>
  EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [LINE_SEPARATOR] });

describe('externalUpdate', () => {
  it('the document keeps \\r\\n, a BOM and tabs byte for byte', () => {
    const doc = '﻿a\r\nb\tc\n';
    assert.strictEqual(EditorState.create({ doc, extensions: [LINE_SEPARATOR] }).doc.toString(), doc);
  });

  it('an outside value is one small change that keeps the cursor', () => {
    const state = stateOf('let a = 1\nub = 2', 3);
    const spec = externalUpdate(state, 'let a = 1\nub = 3');
    assert.isNotNull(spec);
    const tr = state.update(spec);
    assert.strictEqual(tr.newDoc.toString(), 'let a = 1\nub = 3');
    assert.strictEqual(tr.newSelection.main.head, 3);
    const touched: Array<[number, number]> = [];
    tr.changes.iterChangedRanges((from, to) => touched.push([from, to]));
    assert.deepStrictEqual(touched, [[15, 16]]);
    assert.isTrue(tr.annotation(External) === true);
  });

  it('no update for the same value', () => {
    assert.isNull(externalUpdate(stateOf('abc', 1), 'abc'));
  });

  it('a shorter value clamps the cursor', () => {
    const state = stateOf('abcdef', 6);
    assert.strictEqual(state.update(externalUpdate(state, 'ab')!).newSelection.main.head, 2);
  });

  it('a value the editor reported before its last edit is the caller lagging, not a change (#189)', () => {
    const state = stateOf('ub = 12', 7);
    assert.isNull(externalUpdate(state, 'ub = 1', ['ub = 1', 'ub = 12']));
    assert.isNotNull(externalUpdate(state, 'ub = 9', ['ub = 1', 'ub = 12']));
  });

  it('undo after an outside value takes back the last typing and keeps the outside change', () => {
    let state = EditorState.create({ doc: 'abc', extensions: [LINE_SEPARATOR, history()] });
    state = state.update({ changes: { from: 3, insert: 'X' }, userEvent: 'input.type' }).state;
    state = state.update(externalUpdate(state, 'ZabcX')!).state;
    undo({ state, dispatch: (tr) => (state = tr.state) });
    assert.strictEqual(state.doc.toString(), 'Zabc');
  });
});

describe('pastedText', () => {
  it.each([
    ['a Windows line end', 'a\r\nb\r\n', 'a\nb\n'],
    ['a lone \\r', 'a\rb', 'a\nb'],
    ['a \\n as it is', 'a\nb', 'a\nb'],
  ])('turns %s into \\n', (_, text, expected) => assert.strictEqual(pastedText(text), expected));
});
