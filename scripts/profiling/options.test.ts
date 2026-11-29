import { expect, test } from 'vitest';
import { baseRunName, parseOptions, UsageError } from './options.ts';
import { SCENARIO_NAMES } from './results.ts';
import { PROFILING_ROOT, runDir } from './run-dir.ts';

const NOW = new Date(2026, 10, 23, 9, 5);
const parse = (...argv: string[]) => parseOptions(argv, NOW);

test('--base names the ref measured first, as the run <name>.base', () => {
  const options = parse('chat', '--base', 'origin/master', '--name', 'pr-12');
  expect(options).toMatchObject({ command: 'run', scenarios: ['chat'], base: 'origin/master', compare: null });
  expect(baseRunName(options.name)).toBe('pr-12.base');
  expect(parse('chat').base).toBeNull();
});

test('--base is refused with --compare, with --no-build, and for a ref that reads as an option', () => {
  expect(() => parse('chat', '--base', 'master', '--compare', 'before')).toThrow(UsageError);
  expect(() => parse('chat', '--base', 'master', '--compare', 'before')).toThrow('one reference at a time');
  expect(() => parse('chat', '--base', 'master', '--no-build')).toThrow('the base has no build to reuse');
  expect(() => parse('chat', '--base=-x')).toThrow('--base takes a git ref');
  expect(() => parse('chat', '--base=')).toThrow('--base takes a git ref');
});

test('a run without a name is named by the date and time, and scenarios keep their order of the list', () => {
  const options = parse('load', 'idle');
  expect(options.name).toBe('2026-11-23-0905');
  expect(options.scenarios).toEqual(['idle', 'load']);
});

test('a run name stays a folder of .cache/profiling: no separator, neither . nor ..', () => {
  for (const name of ['..', '.', 'a/b', '../x', ''])
    expect(() => parse('chat', `--name=${name}`), name).toThrow(UsageError);
  expect(() => parse('chat', '--compare', '..')).toThrow('--compare must match');
  expect(() => parseOptions(['report', '..'], NOW)).toThrow('the run must match');
  expect(parse('chat', '--name', 'pr-12.v2_a').name).toBe('pr-12.v2_a');
  expect(parse('chat', '--name', '.hidden').name).toBe('.hidden');
  expect(() => runDir('..')).toThrow('not the name of a profiling run');
  expect(runDir('pr-12.base').path).toBe(`${PROFILING_ROOT}/pr-12.base`);
});

test('--affected alone takes every scenario as a candidate and master as the base (#108)', () => {
  const options = parse('--affected');
  expect(options).toMatchObject({ affected: true, base: 'master', compare: null });
  expect(options.scenarios).toEqual([...SCENARIO_NAMES]);
  expect(parse('wire', 'chat', '--affected', '--base', 'origin/main')).toMatchObject({
    affected: true,
    base: 'origin/main',
    scenarios: ['wire', 'chat'],
  });
  expect(parse('chat').affected).toBe(false);
});

test('--affected is refused with --compare and with --no-build (#108)', () => {
  expect(() => parse('--affected', '--compare', 'before')).toThrow('does not take --compare');
  expect(() => parse('--affected', '--no-build')).toThrow('drop --no-build');
});

test('--fail-on-growth needs a reference to grow from (#141)', () => {
  expect(parse('wire', '--base', 'master', '--fail-on-growth').failOnGrowth).toBe(true);
  expect(parse('wire', '--compare', 'before', '--fail-on-growth').failOnGrowth).toBe(true);
  expect(parse('wire', '--affected', '--fail-on-growth').failOnGrowth).toBe(true);
  expect(() => parse('wire', '--fail-on-growth')).toThrow('--fail-on-growth needs a reference');
  expect(parse('wire', '--base', 'master').failOnGrowth).toBe(false);
});
