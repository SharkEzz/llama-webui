import { Array as Arr, Option } from 'effect';
import { expect, test } from 'vitest';
import { applyEmits } from './presetEmits';

const namesOf = (f: string) => (f === '-np' || f === '--parallel' ? ['-np', '--parallel'] : [f]);
const EMITS = {
  pins: {},
  flags: [
    { flag: '--jinja', value: null },
    { flag: '--parallel', value: '4' },
    { flag: '--numa', value: 'distribute' },
  ],
  env: { A: 'preset', B: 'preset' },
};
const NONE = { flags: {}, env: {} };
const page = { serverArgs: ['-np', '2', '--mlock'], env: { B: 'page' }, namesOf };

test("by default a preset's flags and variables sit under the page's, each line saying what runs (#176)", () => {
  const r = applyEmits({ emits: EMITS, ...page, choices: NONE });
  expect(r.args).toEqual(['--jinja', '--numa', 'distribute', '-np', '2', '--mlock']);
  expect(r.env).toEqual({ A: 'preset', B: 'page' });
  expect(Arr.map(r.lines, (l) => [l.kind, l.name, l.value, l.yours, l.status])).toEqual([
    ['flag', '--jinja', null, null, 'added'],
    ['flag', '--parallel', '4', '-np 2', 'replaced'],
    ['flag', '--numa', 'distribute', null, 'added'],
    ['env', 'A', 'preset', null, 'added'],
    ['env', 'B', 'preset', 'page', 'replaced'],
  ]);
});

test('the user leaves out what a preset adds and forces what the page replaces (#176)', () => {
  const choices = {
    flags: { '--jinja': 'leave-out', '--parallel': 'force' },
    env: { A: 'leave-out', B: 'force' },
  } as const;
  const r = applyEmits({ emits: EMITS, ...page, choices });
  expect(r.args).toEqual(['--numa', 'distribute', '--mlock', '--parallel', '4']);
  expect(r.env).toEqual({ B: 'preset' });
  expect(Arr.map(r.lines, (l) => l.status)).toEqual(['left-out', 'forced', 'added', 'left-out', 'forced']);
});

test('a choice for a name the preset no longer sets does nothing, and forcing a line the page does not set adds it (#176)', () => {
  const choices = { flags: { '--gone': 'leave-out', '--numa': 'force' }, env: { GONE: 'force' } } as const;
  const r = applyEmits({ emits: EMITS, ...page, choices });
  expect(r.args).toEqual(['--jinja', '-np', '2', '--mlock', '--numa', 'distribute']);
  expect(
    Arr.findFirst(r.lines, (l) => l.name === '--numa').pipe(
      Option.map((l) => l.status),
      Option.getOrNull,
    ),
  ).toBe('added');
  expect(r.lines).toHaveLength(5);
});
