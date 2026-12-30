import {
  type ArgIssue,
  describeFlag,
  type Flag,
  type FlagCatalog,
  flagOf,
  reservedFlag,
  reservedFlagMessage,
  unknownFlags,
} from '@llama-webui/shared';
import { Option } from 'effect';

/*
 * What the arguments editor decides, apart from React: the problems of the arguments, the flag whose help shows, what
 * a completion writes, what a key does while suggestions are listed, and the hint under the field.
 */

/** A reserved flag: what a profile may not set. */
export const reservedIssue: ArgIssue = ({ arg }) =>
  Option.map(Option.fromUndefinedOr(reservedFlag(arg)), reservedFlagMessage);

/** The refused arguments' messages, once each, and the flags llama-server does not take (`unknownFlags`) besides. */
export function argsProblems(
  parsed: string[] | { error: string },
  catalog: FlagCatalog | null,
  issue: ArgIssue,
): { refused: string[]; unknown: string[] } {
  if (!Array.isArray(parsed)) return { refused: [], unknown: [] };
  const messages = new Set<string>();
  const refusedFlags = new Set<string>();
  parsed.forEach((arg, index) => {
    const problem = issue({ arg, index, args: parsed });
    if (Option.isSome(problem)) {
      messages.add(problem.value);
      refusedFlags.add(arg.split('=')[0]!);
    }
  });
  const refused = [...messages];
  const unknown = catalog
    ? [...new Set(unknownFlags(catalog, parsed))].filter((f) => !refusedFlags.has(f.replace('=', '')))
    : [];
  return { refused, unknown };
}

/** The flag whose help shows: the word under the cursor, or, for a value, the flag before it. */
export const flagUnderCursor = (
  catalog: FlagCatalog | null,
  at: { word: string; previous: string },
): Flag | undefined =>
  catalog
    ? (flagOf(catalog, at.word) ?? (!at.word.startsWith('-') ? flagOf(catalog, at.previous) : undefined))
    : undefined;

/** The text once `name` replaces the word under the cursor, followed by one space, and the cursor after that space. */
export function acceptFlag(
  value: string,
  at: { start: number; end: number },
  name: string,
): { text: string; cursor: number } {
  return {
    text: `${value.slice(0, at.start)}${name} ${value.slice(at.end).replace(/^ /, '')}`,
    cursor: at.start + name.length + 1,
  };
}

export type KeyAction = 'next' | 'previous' | 'accept' | 'dismiss';

/**
 * What a key does while `count` suggestions are listed; null: the key keeps its role. Enter only completes after
 * picking with the arrows (`navigated`), and an Enter that ends an IME composition picks the text, not the flag.
 */
export function keyAction(key: string, count: number, navigated: boolean, composing: boolean): KeyAction | null {
  if (count === 0) return null;
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'previous';
  if (key === 'Tab') return 'accept';
  if (key === 'Enter' && navigated && !composing) return 'accept';
  if (key === 'Escape') return 'dismiss';
  return null;
}

/** The suggestion highlighted after an arrow: the list wraps around. */
export const stepActive = (active: number, action: 'next' | 'previous', count: number): number =>
  action === 'next' ? (active + 1) % count : (active - 1 + count) % count;

/** The suggestion a completion takes: the highlighted one, else the first. */
export const pickSuggestion = (suggestions: string[], active: number): string => suggestions[active] ?? suggestions[0]!;

/** Whether a key-up rereads the cursor: not for the keys the suggestions handle. */
export const tracksCursor = (key: string): boolean => !['ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Escape'].includes(key);

/** A suggestion's help, without the environment variable that sets the flag. */
export const suggestionHelp = (help: string): string => help.replaceAll(/\s*\(env: [A-Z0-9_]+\)/g, '');

export type EditorHint = { kind: 'flag'; text: string } | { kind: 'unavailable'; error: string } | { kind: 'usage' };

/** The line under the field: the flag's help, else why there is no catalog, else how to start; none without catalog. */
export function editorHint(
  flag: Flag | undefined,
  catalogError: string | null | undefined,
  withCatalog: boolean,
): EditorHint | null {
  if (flag) return { kind: 'flag', text: describeFlag(flag) };
  if (catalogError) return { kind: 'unavailable', error: catalogError };
  if (withCatalog) return { kind: 'usage' };
  return null;
}
