import { expect, test } from 'vitest';
import { mergeFlags } from './args.ts';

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

test('a long name written with underscores is the same flag (#264)', () => {
  expect(mergeFlags(['-c', '4096'], ['--ctx_size', '8192', '--numa', 'isolate'])).toEqual({
    args: ['-c', '4096', '--numa', 'isolate'],
    dropped: ['--ctx-size'],
  });
});

test('a flag is recognised under each name the catalog gives it (#175)', () => {
  const namesOf = (flag: string) => (flag === '-fa' || flag === '--flash-attn' ? ['-fa', '--flash-attn'] : [flag]);
  expect(mergeFlags(['-fa', 'on'], ['--flash-attn', 'off', '--jinja'], namesOf)).toEqual({
    args: ['-fa', 'on', '--jinja'],
    dropped: ['--flash-attn'],
  });
});
