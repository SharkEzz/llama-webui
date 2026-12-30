import { benchArgIssue, catalogFrom, serverArgIssue } from '@llama-webui/shared';
import { Option } from 'effect';
import { describe, expect, test } from 'vitest';
import {
  acceptFlag,
  argsProblems,
  editorHint,
  flagUnderCursor,
  keyAction,
  pickSuggestion,
  reservedIssue,
  stepActive,
  suggestionHelp,
  tracksCursor,
} from './argsEditorLook';
import { parseArgs } from './argsText';

const catalog = catalogFrom([
  {
    names: ['-c', '--ctx-size'],
    value: 'N',
    help: 'size of the prompt context (env: LLAMA_ARG_CTX_SIZE)',
    section: 'common',
  },
  { names: ['--port'], value: 'PORT', help: 'port to listen (env: LLAMA_ARG_PORT)', section: 'server' },
  { names: ['--jinja'], help: 'use jinja template', section: 'server' },
]);
const ctx = catalog.byName.get('--ctx-size')!;

describe('argsProblems', () => {
  test('the bench editor reports a repeated lazy mode across aliases', () => {
    expect(argsProblems(parseArgs('-lzm on --lazy_mode off'), null, benchArgIssue).refused).toEqual([
      'set --lazy-mode only once',
    ]);
  });

  test('a refused flag is reported once, and not also as unknown, even written --x=1', () => {
    const parsed = parseArgs('--port 1 --port=2 --host=0.0.0.0 --nope --jinja');
    expect(argsProblems(parsed, catalog, serverArgIssue)).toEqual({
      refused: [...new Set(['--port', '--host'].flatMap((f) => Option.toArray(serverArgIssue({ arg: f }))))],
      unknown: ['--nope'],
    });
  });

  test('a value after = is a problem even when the flag is known: llama-server takes it after a space (#225)', () => {
    expect(argsProblems(parseArgs('--ctx-size=4096 -c 1'), catalog, reservedIssue).unknown).toEqual(['--ctx-size=']);
  });

  test('nothing is unknown without a catalog, and text that does not parse has no problems', () => {
    expect(argsProblems(parseArgs('--nope'), null, reservedIssue)).toEqual({ refused: [], unknown: [] });
    expect(argsProblems(parseArgs('--nope "open'), catalog, reservedIssue)).toEqual({ refused: [], unknown: [] });
  });

  test('the default issue refuses the reserved flags', () => {
    expect(Option.isSome(reservedIssue({ arg: '--port' }))).toBe(true);
    expect(Option.isNone(reservedIssue({ arg: '-c' }))).toBe(true);
  });
});

describe('flagUnderCursor', () => {
  test('the flag under the cursor, or for a value the flag before it', () => {
    expect(flagUnderCursor(catalog, { word: '-c', previous: '' })).toBe(ctx);
    expect(flagUnderCursor(catalog, { word: '8192', previous: '--ctx-size' })).toBe(ctx);
    expect(flagUnderCursor(catalog, { word: '', previous: '-c' })).toBe(ctx);
  });

  test('a word that starts with - never takes the help of the flag before it; nothing without a catalog', () => {
    expect(flagUnderCursor(catalog, { word: '--ctx', previous: '-c' })).toBeUndefined();
    expect(flagUnderCursor(null, { word: '-c', previous: '' })).toBeUndefined();
  });
});

describe('acceptFlag', () => {
  test('the name replaces the word, then one space, and the cursor goes after it', () => {
    expect(acceptFlag('-c 1 --ct', { start: 5, end: 9 }, '--ctx-size')).toEqual({
      text: '-c 1 --ctx-size ',
      cursor: 16,
    });
    expect(acceptFlag('--ct 1', { start: 0, end: 4 }, '--ctx-size')).toEqual({ text: '--ctx-size 1', cursor: 11 });
  });
});

describe('keyAction', () => {
  test('with suggestions: the arrows move, Tab completes, Escape dismisses, other keys keep their role', () => {
    expect(keyAction('ArrowDown', 2, false, false)).toBe('next');
    expect(keyAction('ArrowUp', 2, false, false)).toBe('previous');
    expect(keyAction('Tab', 2, false, false)).toBe('accept');
    expect(keyAction('Escape', 2, false, false)).toBe('dismiss');
    expect(keyAction('a', 2, true, false)).toBeNull();
  });

  test('Enter completes only after the arrows, and never at the end of an IME composition', () => {
    expect(keyAction('Enter', 2, false, false)).toBeNull();
    expect(keyAction('Enter', 2, true, false)).toBe('accept');
    expect(keyAction('Enter', 2, true, true)).toBeNull();
  });

  test('no suggestion: every key keeps its role', () => {
    for (const key of ['ArrowDown', 'Tab', 'Escape', 'Enter']) expect(keyAction(key, 0, true, false)).toBeNull();
  });

  test('the arrows wrap around the list', () => {
    expect(stepActive(2, 'next', 3)).toBe(0);
    expect(stepActive(0, 'previous', 3)).toBe(2);
    expect(stepActive(0, 'next', 3)).toBe(1);
  });

  test('the suggestion picked: the active one, else the first', () => {
    expect(pickSuggestion(['a', 'b'], 1)).toBe('b');
    expect(pickSuggestion(['a', 'b'], 5)).toBe('a');
  });

  test('a key-up rereads the cursor, except for the keys the list handles', () => {
    expect(tracksCursor('ArrowLeft')).toBe(true);
    for (const key of ['ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Escape']) expect(tracksCursor(key)).toBe(false);
  });
});

describe('suggestionHelp', () => {
  test('the help without its environment variable', () => {
    expect(suggestionHelp(ctx.help)).toBe('size of the prompt context');
  });
});

describe('editorHint', () => {
  test("the flag's help first, then the catalog's error, then how to start, then nothing", () => {
    expect(editorHint(ctx, 'down', true)).toEqual({
      kind: 'flag',
      text: '-c, --ctx-size N — size of the prompt context',
    });
    expect(editorHint(undefined, 'down', true)).toEqual({ kind: 'unavailable', error: 'down' });
    expect(editorHint(undefined, undefined, true)).toEqual({ kind: 'usage' });
    expect(editorHint(undefined, '', true)).toEqual({ kind: 'usage' });
    expect(editorHint(undefined, null, false)).toBeNull();
  });
});
