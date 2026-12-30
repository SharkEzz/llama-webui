import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { BENCH_MANAGED_FLAGS, ignoredByBench, LISTED_VALUES, PARAM_FLAGS, serverArgIssue } from '../bench.ts';
import { RESERVED_FLAGS, RESERVED_VARIABLES } from '../profile.ts';
import { parseBenchHelp } from './bench.ts';
import { DRAFT_TYPES, specTypeChoices, specTypeFor } from './drafts.ts';
import { acceptsFlag, flagOf, parseHelp, valuesOf } from './flags.ts';

/*
 * The lists of flags and values written by hand, against the whole `--help` of a llama-server (b13840). To see what a
 * newer build changes: `llama-server --help > testdata/llama-server-help-full.txt`, then these tests and those of
 * `app/server/flags/listed.test.ts`.
 */
const fixture = (path: string) => readFile(join(import.meta.dirname, '../../../../testdata', path), 'utf8');
const HELP = await fixture('llama-server-help-full.txt');
const catalog = parseHelp(HELP);
const namesOf = (flag: string) => flagOf(catalog, flag)?.names ?? [flag];

describe('the lists written by hand, against --help (#264)', () => {
  test('the whole help is read: every flag has a name, a help and a section', () => {
    expect(catalog.flags).toHaveLength(279);
    expect(catalog.byName.size).toBe(439);
    expect(catalog.flags.filter((flag) => flag.help === '' || flag.section === '')).toEqual([]);
  });

  test('a field of Benchmark covers its flag under every name', () => {
    for (const flag of PARAM_FLAGS)
      for (const arg of namesOf(flag)) expect(serverArgIssue({ arg })._tag, arg).toBe('Some');
  });

  test.each(LISTED_VALUES)('the values of %s', (flag, values) => {
    expect(valuesOf(flagOf(catalog, flag)!).toSorted()).toEqual([...values].toSorted());
  });

  test('a reserved flag is known, and refused under every name', () => {
    const listed: ReadonlyArray<string> = RESERVED_FLAGS;
    const names = RESERVED_FLAGS.flatMap(namesOf).filter((name) => !name.startsWith('--no-'));
    expect(names.filter((name) => !listed.includes(name))).toEqual([]);
    expect(listed.filter((flag) => !acceptsFlag(catalog, flag))).toEqual([]);
  });

  test('a reserved variable is known, but for the one of older builds', () => {
    expect(Object.keys(RESERVED_VARIABLES).filter((name) => !HELP.includes(`(env: ${name})`))).toEqual([
      'LLAMA_ARG_MODEL_DRAFT',
    ]);
  });

  test('every flag of the draft model is one llama-bench ignores, under every name', () => {
    const draft = catalog.flags.filter((flag) => flag.names.some((name) => /^--spec-|-draft$/.test(name)));
    expect(draft.length).toBeGreaterThan(30);
    const names = draft.flatMap((flag) => flag.names);
    expect(ignoredByBench({ args: names, namesOf }).map((ignored) => ignored.flag)).toEqual(names);
  });

  test('the flags of llama-bench that llama-webui sets', async () => {
    const listed = parseBenchHelp(await fixture('llama-bench/help.txt'));
    expect(BENCH_MANAGED_FLAGS.filter((flag) => !listed.includes(flag))).toEqual([]);
  });

  test('the spec type of each kind of draft file', () => {
    const choices = specTypeChoices(catalog);
    expect(DRAFT_TYPES.map(specTypeFor).filter((type) => !choices.includes(type))).toEqual([]);
  });
});
