import { Array as Arr } from 'effect';
import { expect, test } from 'vitest';
import { areasOf, parseLog, prOf } from './gitLog.ts';

test('the areas come from the prefix of a title, as llama.cpp writes them', () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ['opencl : fix f16 MUL_MAT with a single column on Intel GPUs (#36201)', ['opencl']],
    ['cuda: avoid unnecessary loop overhead in small-K MMVQ (#36163)', ['cuda']],
    ['ci, tests, backends : fix recurring CI failures (#36186)', ['ci', 'tests', 'backends']],
    ['HIP/CUDA: improve the kernel (#1)', ['hip', 'cuda']],
    ['models(granite): add a variant (#2)', ['models']],
    ['ggml-hrx : enable Windows CI (#35735)', ['ggml-hrx']],
    // No prefix, or a colon in a sentence.
    ['Add Spark2.6 chat template (#3)', []],
    ['Fix the case where it fails: retry (#4)', []],
    ['fix std::move (#5)', []],
  ];
  expect(Arr.map(cases, ([title]) => areasOf(title))).toStrictEqual(Arr.map(cases, ([, areas]) => areas));
});

test('the pull request is the one a title ends with', () => {
  expect(prOf('server : fix a crash (#36133)')).toBe(36133);
  expect(prOf('Revert "server : fix (#12)" (#34)')).toBe(34);
  expect(prOf('sync : ggml')).toBeNull();
  expect(prOf('fix #12 in the parser')).toBeNull();
});

test('a log gives its commits with their build tag, whatever the other refs', () => {
  const line = (...fields: ReadonlyArray<string>) => Arr.join(fields, '\x1f');
  const output = Arr.join(
    [
      line('aaa', 'Ann', '1798585141', 'mtmd : a (#7)', 'tag: b13810'),
      line('bbb', 'Bob', '1798585140', 'server: b', 'HEAD -> master, tag: b13809, origin/master'),
      line('ccc', 'Cy', '1798585139', 'c', ''),
      'not a commit',
      '',
    ],
    '\0',
  );
  expect(parseLog(output)).toStrictEqual([
    { id: 'aaa', title: 'mtmd : a (#7)', areas: ['mtmd'], pr: 7, author: 'Ann', at: 1798585141000, tag: 'b13810' },
    { id: 'bbb', title: 'server: b', areas: ['server'], pr: null, author: 'Bob', at: 1798585140000, tag: 'b13809' },
    { id: 'ccc', title: 'c', areas: [], pr: null, author: 'Cy', at: 1798585139000, tag: null },
  ]);
});
