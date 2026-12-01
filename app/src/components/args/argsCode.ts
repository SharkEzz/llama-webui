// Arguments in shell syntax as the code editor shows them: pure functions of the text.
import { describeFlag, type FlagCatalog, flagOf, flagSuggestions } from '@llama-webui/shared';
import { Option } from 'effect';
import type { CodeDiagnostic, ToneRange } from '@/components/code/ranges';
import { parseArgs, wordAt } from './argsText';

export interface ArgToken {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

const SPACE = /\s/;
const isFlag = (t: string) => t.length > 1 && t.startsWith('-') && !/^-\d/.test(t);
const nameOf = (t: string) => t.split('=')[0]!;
const withoutEnv = (help: string) => help.replaceAll(/(?<!\s)\s*\(env: [A-Z0-9_]+\)/g, '').trim();

/** Where a quote opened at `i` closes (its index), or the text's length when it never does; `shellSplit`'s rules. */
const closingQuote = (text: string, i: number): number => {
  if (text[i] === "'") {
    const end = text.indexOf("'", i + 1);
    return end < 0 ? text.length : end;
  }
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '"') return j;
    if (text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '\\')) j++;
  }
  return text.length;
};

/** The words of the text with their offsets: separated by whitespace, a quoted part with its spaces in one word. */
export const argTokens = (text: string): ArgToken[] => {
  const tokens: ArgToken[] = [];
  let i = 0;
  while (i < text.length) {
    if (SPACE.test(text[i]!)) {
      i++;
      continue;
    }
    const from = i;
    while (i < text.length && !SPACE.test(text[i]!)) {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '"' || text[i] === "'") i = closingQuote(text, i) + 1;
      else i++;
    }
    i = Math.min(i, text.length);
    tokens.push({ text: text.slice(from, i), from, to: i });
  }
  return tokens;
};

/** Known flags, refused ones (`refused`), unknown ones (to `catalog`, when there is one); values; quoted words. */
export const argsRanges = (
  text: string,
  { catalog, refused }: { catalog: FlagCatalog | null; refused: (arg: string) => boolean },
): ToneRange[] =>
  argTokens(text).flatMap((t): ToneRange[] => {
    if (!isFlag(t.text)) return [{ from: t.from, to: t.to, tone: /^["']/.test(t.text) ? 'string' : 'value' }];
    const end = t.from + nameOf(t.text).length;
    const tone = refused(t.text) ? 'refused' : catalog && !flagOf(catalog, t.text) ? 'unknown' : 'flag';
    return end < t.to
      ? [
          { from: t.from, to: end, tone },
          { from: end, to: t.to, tone: 'value' },
        ]
      : [{ from: t.from, to: t.to, tone }];
  });

/** Where the text stops parsing: the quote left open, or the whole text when it is something else. */
const openQuote = (text: string): number => {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"' || text[i] === "'") {
      const end = closingQuote(text, i);
      if (end >= text.length) return i;
      i = end;
    }
  }
  return 0;
};

/**
 * A text that does not parse: an error from the quote left open to the end. Otherwise a refused flag (`issue`): an
 * error with its message; a flag `catalog` does not know: a warning.
 */
export const argsDiagnostics = (
  text: string,
  { catalog, issue }: { catalog: FlagCatalog | null; issue: (arg: string) => Option.Option<string> },
): CodeDiagnostic[] => {
  const parsed = parseArgs(text);
  if (!Array.isArray(parsed))
    return [{ from: openQuote(text), to: text.length, severity: 'error', message: `Could not parse: ${parsed.error}` }];
  return argTokens(text).flatMap((t): CodeDiagnostic[] => {
    if (!isFlag(t.text)) return [];
    const refusal = issue(t.text);
    if (Option.isSome(refusal)) return [{ from: t.from, to: t.to, severity: 'error', message: refusal.value }];
    if (catalog && !flagOf(catalog, t.text)) {
      const to = t.from + nameOf(t.text).length;
      return [{ from: t.from, to, severity: 'warning', message: 'Unknown to this llama-server' }];
    }
    return [];
  });
};

export interface FlagOption {
  readonly label: string;
  readonly detail: string;
  readonly info: string;
}

/** The flags the word at `pos` starts, with their value and help; null when there are none or no catalogue. */
export const argsCompletion = (
  text: string,
  pos: number,
  catalog: FlagCatalog | null,
): { from: number; to: number; options: FlagOption[] } | null => {
  if (!catalog) return null;
  const { word, start, end } = wordAt(text, pos);
  const names = flagSuggestions(catalog, word);
  if (names.length === 0) return null;
  const options = names.map((label) => {
    const flag = flagOf(catalog, label);
    return { label, detail: flag?.value ?? '', info: withoutEnv(flag?.help ?? '') };
  });
  return { from: start, to: end, options };
};

/** A picked flag replaces the word with its name and one space (the space that followed it is not doubled). */
export const acceptFlag = (
  text: string,
  from: number,
  to: number,
  name: string,
): { changes: { from: number; to: number; insert: string }; cursor: number } => {
  const insert = `${name} `;
  return {
    changes: { from, to: text[to] === ' ' ? to + 1 : to, insert },
    cursor: from + insert.length,
  };
};

/** The flag at `pos` (its name, not its `=value`) and its description; null on a value or an unknown flag. */
export const flagHelpAt = (
  text: string,
  pos: number,
  catalog: FlagCatalog | null,
): { from: number; to: number; text: string } | null => {
  if (!catalog) return null;
  const token = argTokens(text).find((t) => t.from <= pos && pos < t.to);
  if (!token || !isFlag(token.text)) return null;
  const to = token.from + nameOf(token.text).length;
  const flag = flagOf(catalog, token.text);
  return flag && pos < to ? { from: token.from, to, text: describeFlag(flag) } : null;
};
