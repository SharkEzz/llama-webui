import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Flag } from '../api/FlagsApi.ts';
import {
  acceptsFlag,
  catalogFrom,
  catalogOfHelp,
  complete,
  describeFlag,
  flagOf,
  flagSuggestions,
  parseHelp,
  unknownFlags,
} from './flags.ts';

const fixture = (path: string) => readFile(join(import.meta.dirname, '../../../../testdata', path), 'utf8');

const HELP = await fixture('llama-server-help.txt');
const catalog = parseHelp(HELP);

describe('parseHelp', () => {
  test('one flag per entry of the help, each alias known', () => {
    expect(catalog.flags).toHaveLength(47);
    expect(catalog.byName.get('-c')).toBe(catalog.byName.get('--ctx-size')!);
    expect(catalog.byName.get('--n-gpu-layers')).toBe(catalog.byName.get('-ngl')!);
  });

  test("names, value and help, the help's continuation lines joined", () => {
    expect(flagOf(catalog, '--ctx-size')).toStrictEqual({
      names: ['-c', '--ctx-size'],
      value: 'N',
      help: 'size of the prompt context (default: 0, 0 = loaded from model) (env: LLAMA_ARG_CTX_SIZE)',
      section: 'common params',
    });
    expect(flagOf(catalog, '-ngl')?.names).toStrictEqual(['-ngl', '--gpu-layers', '--n-gpu-layers']);
    expect(flagOf(catalog, '--perf')?.names).toStrictEqual(['--perf', '--no-perf']);
    expect(flagOf(catalog, '--perf')?.value).toBe(undefined);
    expect(flagOf(catalog, '--swa-full')?.value).toBe(undefined);
    expect(flagOf(catalog, '-fa')?.value).toBe('[on|off|auto]');
    expect(flagOf(catalog, '--lora-scaled')?.value).toBe('FNAME:SCALE,...');
    expect(flagOf(catalog, '-ncmoe')?.names).toStrictEqual(['-ncmoe', '--n-cpu-moe']);
  });

  test('a value too long for the names column puts the help on the next line', () => {
    expect(flagOf(catalog, '-ot')).toStrictEqual({
      names: ['-ot', '--override-tensor'],
      value: '<tensor name pattern>=<buffer type>,...',
      help: 'override tensor buffer type (env: LLAMA_ARG_OVERRIDE_TENSOR)',
      section: 'common params',
    });
    expect(flagOf(catalog, '--split-mode')?.value).toBe('{none,layer,row,tensor}');
    expect(flagOf(catalog, '--split-mode')?.help ?? '').toMatch(
      /^how to split the model across multiple GPUs, one of: - none: use one GPU only/,
    );
  });

  test('each flag is in the section that lists it', () => {
    expect(flagOf(catalog, '--temp')?.section).toBe('sampling params');
    expect(flagOf(catalog, '--jinja')?.section).toBe('example-specific params');
  });

  test('text that is not a help gives no flag', () => {
    expect(parseHelp('').flags).toStrictEqual([]);
    expect(parseHelp('error: unknown option\nusage: …\n').flags).toStrictEqual([]);
  });
});

describe('flagOf', () => {
  test('reads the flag of an argument written with =, ignores what is not a flag', () => {
    expect(flagOf(catalog, '--ctx-size=8192')?.names[1]).toBe('--ctx-size');
    expect(flagOf(catalog, '8192')).toBe(undefined);
    expect(flagOf(catalog, '--nope')).toBe(undefined);
  });
});

describe('complete', () => {
  test('a single match is completed and followed by a space', () => {
    expect(complete(catalog, '--ctx')).toStrictEqual({ insert: '-size ', candidates: ['--ctx-size'] });
  });

  test('several matches: their common part, and the list', () => {
    expect(complete(catalog, '--cpu-')).toStrictEqual({
      insert: '',
      candidates: [
        '--cpu-mask',
        '--cpu-mask-batch',
        '--cpu-moe',
        '--cpu-range',
        '--cpu-range-batch',
        '--cpu-strict',
        '--cpu-strict-batch',
      ],
    });
    expect(complete(catalog, '--cpu-r')).toStrictEqual({
      insert: 'ange',
      candidates: ['--cpu-range', '--cpu-range-batch'],
    });
  });

  test('long names come before short ones', () => {
    expect(complete(catalog, '-n').candidates).toStrictEqual(['-n', '-ncffn', '-ncmoe', '-ngl']);
    expect(complete(catalog, '-').candidates.slice(0, 2)).toStrictEqual(['--batch-size', '--cache-list']);
  });

  test('no match', () => {
    expect(complete(catalog, '--zzz')).toStrictEqual({ insert: '', candidates: [] });
  });
});

describe('unknownFlags', () => {
  test('flags the installed llama-server does not list; values and negative numbers are not flags', () => {
    expect(
      unknownFlags(catalog, ['--foo', '-ngl', '99', '--keep', '-1', '--ctx-size=4096', '--bar=1', '-']),
    ).toStrictEqual(['--foo', '--ctx-size=', '--bar=']);
  });

  test('the value of a flag is not a flag, even when it starts with a dash (#225)', () => {
    expect(unknownFlags(catalog, ['--ctx-size', '-x', '--foo', '-y'])).toStrictEqual(['--foo', '-y']);
    // The flag takes no value: what follows is an argument of its own.
    expect(unknownFlags(catalog, ['--swa-full', '-y'])).toStrictEqual(['-y']);
  });

  test('a value after = is refused by llama-server, and never shown: it can be a key (#225)', () => {
    // b13840: `error: invalid argument: --ctx-size=4096`
    expect(unknownFlags(catalog, ['--ctx-size=4096', '-c=1', '--api-key=secret', '-y'])).toStrictEqual([
      '--ctx-size=',
      '-c=',
      '--api-key=',
      '-y',
    ]);
    // A flag and its value saved as one argument, through the API or an import.
    expect(unknownFlags(catalog, ['--api-key secret', '--api-key a=b', '--x=a b'])).toStrictEqual([
      '--api-key …',
      '--api-key …',
      '--x=',
    ]);
    // In a value, = is part of it.
    expect(unknownFlags(catalog, ['-ot', 'exps=CPU', '--ctx-size', '-a=b'])).toStrictEqual([]);
  });

  test('a long flag may be written with underscores, as llama-server takes it (#225)', () => {
    expect(unknownFlags(catalog, ['--ctx_size', '4096', '--swa_full', '--no_such'])).toStrictEqual(['--no_such']);
  });

  test('a flag the help lists as removed is unknown: llama-server refuses to start with it (#225)', () => {
    // As b13840 prints them.
    const removed = parseHelp(
      [
        '----- common params -----',
        '',
        '--draft, --draft-n, --draft-max N       the argument has been removed. use --spec-draft-n-max or',
        '                                        --spec-ngram-mod-n-max',
        '                                        (env: LLAMA_ARG_DRAFT_MAX)',
        '--cache-disk-max-size N                 set the maximum size of the disk prompt cache directory in MiB, the',
        '                                        oldest files are removed first (default: -1, -1 - no limit)',
      ].join('\n'),
    );
    expect(unknownFlags(removed, ['--draft-max', '-1', '--cache-disk-max-size', '8'])).toStrictEqual(['--draft-max']);
    expect(acceptsFlag(removed, '--draft')).toBe(false);
    expect(acceptsFlag(removed, '--cache-disk-max-size')).toBe(true);
  });
});

describe('describeFlag', () => {
  test('names, value and help on one line, without the environment variable', () => {
    expect(describeFlag(flagOf(catalog, '-c')!)).toBe(
      '-c, --ctx-size N — size of the prompt context (default: 0, 0 = loaded from model)',
    );
    expect(describeFlag(flagOf(catalog, '--swa-full')!)).toBe(
      '--swa-full — use full-size SWA cache (default: false) [(more info)](https://github.com/ggml-org/llama.cpp/pull/13194#issuecomment-2868343055)',
    );
  });

  test('a help with a long run of spaces is read in linear time', () => {
    const flag: Flag = { names: ['--x'], help: `a${' '.repeat(50_000)}b (env: LLAMA_X)`, section: 'common params' };
    const start = performance.now();
    expect(describeFlag(flag)).toBe(`--x — a${' '.repeat(50_000)}b`);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe('catalogFrom', () => {
  test('rebuilds the name index from the flag list sent by the API', () => {
    const c = catalogFrom(JSON.parse(JSON.stringify(catalog.flags)) as Flag[]);
    expect(c.flags).toHaveLength(47);
    expect(c.byName.get('-ngl')).toBe(c.byName.get('--n-gpu-layers')!);
  });
});

describe('flagSuggestions', () => {
  test('a word that is already a complete flag gets no suggestion (Enter must not swap it for a longer one)', () => {
    expect(flagSuggestions(catalog, '--cpu-range', 8)).toStrictEqual([]);
    expect(flagSuggestions(catalog, '-c', 8)).toStrictEqual([]);
  });

  test('an unfinished word gets the flags it starts, at most max', () => {
    expect(flagSuggestions(catalog, '--cpu-r', 8)).toStrictEqual(['--cpu-range', '--cpu-range-batch']);
    expect(flagSuggestions(catalog, '--cpu-', 3)).toHaveLength(3);
  });

  test('values and flags written with = get no suggestion', () => {
    expect(flagSuggestions(catalog, '8192', 8)).toStrictEqual([]);
    expect(flagSuggestions(catalog, '--ctx=1', 8)).toStrictEqual([]);
    expect(flagSuggestions(catalog, '', 8)).toStrictEqual([]);
  });
});

test('catalogOfHelp gives the catalogue of a --help, null when it lists no flag (#116)', () => {
  expect(catalogOfHelp(HELP)?.flags.length ?? 0).toBeGreaterThan(0);
  expect(catalogOfHelp('usage: something else\n')).toBe(null);
  expect(catalogOfHelp('')).toBe(null);
});
