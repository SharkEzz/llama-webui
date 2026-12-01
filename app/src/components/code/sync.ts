import { Annotation, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';

/** Lines split on `\n` only: the document is the value byte for byte (a `\r` stays a character), as the parsers read it. */
export const LINE_SEPARATOR = EditorState.lineSeparator.of('\n');

/** A pasted or dropped text's line ends as `\n`: the separator above would keep a `\r` as an invisible character. */
export const pastedText = (text: string): string => text.replaceAll(/\r\n?/g, '\n');

/** Marks a transaction that brings in a value from outside: the editor does not report it as typed. */
export const External = Annotation.define<boolean>();

/**
 * The transaction that makes the document `value`, or null when it already is, or when `value` is among the texts the
 * editor `reported` that the caller has not given back yet (the caller lagging behind the typing, not a change: bringing
 * it in would erase the last keys, #189): the smallest change (the common start and end kept), so the selection maps
 * through it; out of the undo history.
 */
export const externalUpdate = (
  state: EditorState,
  value: string,
  reported: ReadonlyArray<string> = [],
): TransactionSpec | null => {
  const doc = state.doc.toString();
  if (doc === value || reported.includes(value)) return null;
  const most = Math.min(doc.length, value.length);
  let start = 0;
  while (start < most && doc.charCodeAt(start) === value.charCodeAt(start)) start++;
  let end = 0;
  while (end < most - start && doc.charCodeAt(doc.length - 1 - end) === value.charCodeAt(value.length - 1 - end)) end++;
  return {
    changes: { from: start, to: doc.length - end, insert: value.slice(start, value.length - end) },
    annotations: [External.of(true), Transaction.addToHistory.of(false)],
  };
};
