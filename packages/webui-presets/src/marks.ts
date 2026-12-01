import { Array as Arr, Option, Record as Rec, Result, String as Str } from 'effect';
import { KEYWORDS } from './ast.ts';
import { ROOT_STAGES } from './context.ts';
import { lexLine, type Token } from './lexer.ts';
import { SIGNATURES } from './signatures.ts';

export type MarkKind = 'keyword' | 'target' | 'string' | 'number' | 'builtin' | 'root' | 'comment';
/** A part of the source an editor colours: offsets in UTF-16 code units, `to` excluded. */
export interface Mark {
  readonly kind: MarkKind;
  readonly from: number;
  readonly to: number;
}

/** A line of a source: its text, its 1-based number, the offset of its first character in the source. */
export interface SourceLine {
  readonly text: string;
  readonly number: number;
  readonly start: number;
}

/** The lines of a source, as the parser reads them: a byte order mark is not part of the first. */
export const linesOf = (source: string): ReadonlyArray<SourceLine> => {
  const lines: Array<SourceLine> = [];
  let start = Str.startsWith('﻿')(source) ? 1 : 0;
  Arr.forEach(Str.split('\n')(Str.substring(start)(source)), (text, i) => {
    lines.push({ text, number: i + 1, start });
    start += text.length + 1;
  });
  return lines;
};

/** The tokens of `text` up to `end`, cut back to where the lexer stops while it stops. */
const lexUpTo = (
  text: string,
  line: number,
  end: number,
): { readonly tokens: ReadonlyArray<Token>; readonly end: number } => {
  const r = lexLine({ text: Str.substring(0, end)(text), line });
  return Result.isSuccess(r) ? { tokens: r.success, end } : lexUpTo(text, line, r.failure.column - 1);
};

const COMMENT = /[ \t\r]*#/y;

/**
 * A line as far as the lexer reads it: its tokens, whether it stops before the end, and where its comment starts (on a
 * line it reads to the end).
 */
export const scanLine = ({
  text,
  line,
}: {
  readonly text: string;
  readonly line: number;
}): {
  readonly tokens: ReadonlyArray<Token>;
  readonly stopped: Option.Option<number>;
  readonly comment: Option.Option<number>;
} => {
  const { tokens, end } = lexUpTo(text, line, text.length);
  if (end < text.length) return { tokens, stopped: Option.some(end), comment: Option.none() };
  const after = Option.match(Arr.last(tokens), { onNone: () => 0, onSome: (t) => t.span.column - 1 + t.span.length });
  COMMENT.lastIndex = after;
  const blank = COMMENT.exec(text)?.[0];
  return {
    tokens,
    stopped: Option.none(),
    comment: blank === undefined ? Option.none() : Option.some(after + blank.length - 1),
  };
};

/** Whether a token is one of these words, or this operator. */
export const isWord =
  (...words: ReadonlyArray<string>) =>
  (t: Token | undefined): boolean =>
    t?._tag === 'Word' && Arr.contains(words, t.text);
export const isOp =
  (op: string) =>
  (t: Token | undefined): boolean =>
    t?._tag === 'Op' && t.text === op;

const KEYWORD_SET: ReadonlySet<string> = new Set(KEYWORDS);

/** The mark of the `k`th token of a line: a word by where it stands, an operator none. */
const kindOf = (tokens: ReadonlyArray<Token>, k: number): Option.Option<MarkKind> => {
  const t = tokens[k];
  if (t === undefined || t._tag === 'Op') return Option.none();
  if (t._tag === 'Number') return Option.some('number');
  if (t._tag === 'String') return Option.some('string');
  const prev = tokens[k - 1];
  const next = tokens[k + 1];
  // A field (`cpu.model`) is neither a root nor a builtin
  if (isOp('.')(prev)) return Option.none();
  if (KEYWORD_SET.has(t.text)) return Option.some('keyword');
  if ((k === 0 && isOp('=')(next)) || (k === 1 && isWord('pin', 'sweep')(prev))) return Option.some('target');
  if (isOp('(')(next) && Rec.has(SIGNATURES, t.text)) return Option.some('builtin');
  if (Rec.has(ROOT_STAGES, t.text)) return Option.some('root');
  return Option.none();
};

/** The marks of `source`, in order, none overlapping. A line the lexer stops on keeps its marks up to there. */
export const marks = (source: string): ReadonlyArray<Mark> =>
  Arr.flatMap(linesOf(source), ({ text, number, start }) => {
    const { tokens, comment } = scanLine({ text, line: number });
    const words = Arr.filterMap(tokens, (t, k) =>
      Option.match(kindOf(tokens, k), {
        onNone: () => Result.failVoid,
        onSome: (kind) => {
          const from = start + t.span.column - 1;
          return Result.succeed<Mark>({ kind, from, to: from + t.span.length });
        },
      }),
    );
    return Option.match(comment, {
      onNone: () => words,
      onSome: (at) => [...words, { kind: 'comment' as const, from: start + at, to: start + text.length }],
    });
  });
