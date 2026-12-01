// A source under another name: only the string of its `preset` statement changes.
import { Array as Arr, String as Str } from 'effect';
import { quoted } from './format.ts';
import { parse } from './parser.ts';

const BOM = '﻿';

/**
 * The source with the string of its `preset` statement replaced, every other character kept; a source without that
 * statement gets `preset "name"` as a new first line.
 */
export const renamed = (o: { readonly source: string; readonly name: string }): string => {
  const bom = Str.startsWith(BOM)(o.source) ? BOM : '';
  const text = Str.slice(bom.length)(o.source);
  const st = Arr.findFirst(parse(o.source).program.statements, (s) => s._tag === 'Preset');
  if (st._tag === 'None') return `${bom}preset ${quoted(o.name)}\n${text}`;
  const { line, column, length } = st.value.nameSpan;
  // Columns count from the start of their line, the lines of a source end with `\n`
  const start =
    Arr.reduce(Arr.take(Str.split('\n')(text), line - 1), 0, (offset, l) => offset + l.length + 1) + column - 1;
  return `${bom}${Str.slice(0, start)(text)}${quoted(o.name)}${Str.slice(start + length)(text)}`;
};
