import { expect, test } from 'vitest';
import { flagsUnder, mergeFlags } from './args.ts';

test('the winners replace the same flags of the others, values included (#175)', () => {
  expect(
    mergeFlags(
      ['-c', '32768', '--numa', 'distribute'],
      ['--jinja', '--ctx-size=8192', '--numa', 'isolate', '--prio', '-1'],
    ),
  ).toEqual({
    args: ['-c', '32768', '--numa', 'distribute', '--jinja', '--prio', '-1'],
    dropped: ['--ctx-size', '--numa'],
  });
});

test('a flag is recognised under each name the catalog gives it (#175)', () => {
  const namesOf = (flag: string) => (flag === '-fa' || flag === '--flash-attn' ? ['-fa', '--flash-attn'] : [flag]);
  expect(mergeFlags(['-fa', 'on'], ['--flash-attn', 'off', '--jinja'], namesOf)).toEqual({
    args: ['-fa', 'on', '--jinja'],
    dropped: ['--flash-attn'],
  });
});

test('the flags under others come first, without those the others set by any name (#176)', () => {
  const namesOf = (f: string) => (f === '-np' || f === '--parallel' ? ['-np', '--parallel'] : [f]);
  expect(flagsUnder(['--jinja', '--parallel', '4', '--numa', 'distribute'], ['-np', '2', '--mlock'], namesOf)).toEqual({
    args: ['--jinja', '--numa', 'distribute', '-np', '2', '--mlock'],
    dropped: ['--parallel'],
  });
  expect(flagsUnder(['--jinja'], [])).toEqual({ args: ['--jinja'], dropped: [] });
  expect(flagsUnder([], ['--mlock'])).toEqual({ args: ['--mlock'], dropped: [] });
});
