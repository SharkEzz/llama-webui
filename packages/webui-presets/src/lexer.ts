import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result, String as Str } from 'effect';
import type { Span } from './ast.ts';

export type Token =
  | { readonly _tag: 'Number'; readonly value: number; readonly text: string; readonly span: Span }
  | { readonly _tag: 'String'; readonly value: string; readonly text: string; readonly span: Span }
  | { readonly _tag: 'Word'; readonly text: string; readonly span: Span }
  | { readonly _tag: 'Op'; readonly text: string; readonly span: Span };

const OPS2 = ['==', '!=', '<=', '>=', '??'];
const OPS1 = ['<', '>', '+', '-', '*', '/', '%', '(', ')', '[', ']', ',', '.', '='];
const SPACE = /[ \t\r]/;
const DIGIT = /[0-9]/;
const WORD_START = /[A-Za-z_]/;

const at = (line: number, column: number, length: number): Span => ({ line, column, length });
const diagnostic = (message: string, span: Span): Diagnostic => ({ message, severity: 'error', ...span });

/** The character at `i`, a whole code point (a character beyond the BMP is two code units). */
const charAt = (text: string, i: number): string =>
  String.fromCodePoint(Option.getOrElse(Str.codePointAt(text, i), () => 0));

/** A string from its opening quote: its value and where it ends, or what is wrong with it. */
const lexString = (text: string, line: number, start: number): Result.Result<Token, Diagnostic> => {
  let value = '';
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      return Result.succeed({
        _tag: 'String',
        value,
        text: Str.substring(start, i + 1)(text),
        span: at(line, start + 1, i + 1 - start),
      });
    }
    if (c === '\\') {
      const next = text[i + 1];
      if (next !== '"' && next !== '\\') {
        const shown = next === undefined ? '\\' : `\\${charAt(text, i + 1)}`;
        return Result.fail(
          diagnostic(`unknown escape “${shown}”: a string escapes only \\" and \\\\`, at(line, i + 1, shown.length)),
        );
      }
      value += next;
      i += 2;
    } else {
      value += c ?? '';
      i += 1;
    }
  }
  return Result.fail(
    diagnostic('unterminated string: it needs its closing "', at(line, start + 1, text.length - start)),
  );
};

/**
 * The tokens of one line (`line` is its 1-based number), up to its comment; the first character that starts no token
 * is a diagnostic.
 */
export const lexLine = ({
  text,
  line,
}: {
  readonly text: string;
  readonly line: number;
}): Result.Result<ReadonlyArray<Token>, Diagnostic> => {
  const tokens: Array<Token> = [];
  const number = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const word = /[A-Za-z_][A-Za-z0-9_]*/y;
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? '';
    if (SPACE.test(c)) {
      i += 1;
    } else if (c === '#') {
      break;
    } else if (c === '"') {
      const s = lexString(text, line, i);
      if (Result.isFailure(s)) return Result.fail(s.failure);
      tokens.push(s.success);
      i += s.success.span.length;
    } else if (DIGIT.test(c)) {
      number.lastIndex = i;
      const raw = number.exec(text)?.[0] ?? c;
      const value = Number(raw);
      const span = at(line, i + 1, raw.length);
      if (!Number.isFinite(value)) return Result.fail(diagnostic(`${raw} is not a finite number`, span));
      tokens.push({ _tag: 'Number', value, text: raw, span });
      i += raw.length;
    } else if (WORD_START.test(c)) {
      word.lastIndex = i;
      const raw = word.exec(text)?.[0] ?? c;
      tokens.push({ _tag: 'Word', text: raw, span: at(line, i + 1, raw.length) });
      i += raw.length;
    } else {
      const two = Str.substring(i, i + 2)(text);
      const op = Arr.contains(OPS2, two) ? two : Arr.contains(OPS1, c) ? c : undefined;
      if (op === undefined) {
        const shown = charAt(text, i);
        return Result.fail(diagnostic(`unexpected character “${shown}”`, at(line, i + 1, shown.length)));
      }
      tokens.push({ _tag: 'Op', text: op, span: at(line, i + 1, op.length) });
      i += op.length;
    }
  }
  return Result.succeed(tokens);
};
