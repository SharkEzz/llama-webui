import { expect, test } from 'vitest';
import { joinOverrides, mergeFlags } from './args.ts';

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

test('the tensor overrides typed after a comma and a space join the first ones (#271)', () => {
  expect(joinOverrides(['-ot', 'a=CUDA0,b=CPU', '-c', '4096'])).toEqual(['-ot', 'a=CUDA0,b=CPU', '-c', '4096']);
  expect(joinOverrides(['-ot', 'a=CUDA0,', 'b=CPU', ',', 'c=CPU', '-c', '1'])).toEqual([
    '-ot',
    'a=CUDA0,b=CPU,c=CPU',
    '-c',
    '1',
  ]);
  for (const flag of ['--override_tensor', '-otd', '--override-tensor-draft', '--spec-draft-override-tensor'])
    expect(joinOverrides([flag, 'a=CUDA0, b=CPU,'])).toEqual([flag, 'a=CUDA0,b=CPU']);
});

test('joinOverrides leaves the next flag, a value without a comma and the other flags as they are (#271)', () => {
  for (const args of [
    ['-ot', 'a=CPU', 'b=CPU'],
    ['-ot', '-c', '4096'],
    ['-ot'],
    ['-ot', ','],
    ['-dev', 'CUDA0,', 'CUDA1'],
    ['--override-tensor=a=CPU,', 'b=CPU'],
  ])
    expect(joinOverrides(args)).toEqual(args);
  expect(joinOverrides(['-ot', 'a=CPU,', '-c', '1'])).toEqual(['-ot', 'a=CPU', '-c', '1']);
});
