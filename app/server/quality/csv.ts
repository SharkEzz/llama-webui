import { Array as Arr, Result } from 'effect';

/**
 * The rows of an RFC 4180 CSV text: fields separated by commas, rows by CRLF (or LF), a field quoted by `"` may hold
 * commas and line breaks, `""` is one quote. No row for the line break that ends the text; a byte order mark is dropped.
 * A quote left open at the end of the text (a truncated file) is a failure, with what it says.
 */
export const parseCsv = (text: string): Result.Result<ReadonlyArray<ReadonlyArray<string>>, string> => {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let field = '';
  let quoted = false;
  /** Something of the row has been read (a comma, a quote, a character): the end of the text ends a row. */
  let started = false;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    started = false;
  };
  const chars = Arr.fromIterable(text);
  const start = chars[0] === '\uFEFF' ? 1 : 0;
  for (let i = start; i < chars.length; i++) {
    const char = chars[i];
    const next = chars[i + 1];
    if (quoted) {
      if (char !== '"') field += char;
      else if (next === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (char === ',') {
      endField();
      started = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && next === '\n') i++;
      endRow();
    } else {
      field += char;
      started = true;
    }
  }
  if (quoted) return Result.fail('a quoted field is not closed at the end of the text');
  if (started) endRow();
  return Result.succeed(rows);
};
