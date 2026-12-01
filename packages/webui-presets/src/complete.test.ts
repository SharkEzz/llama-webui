import { Array as Arr, Option, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { complete } from './complete.ts';
import { ROOT_DOCS, STATEMENT_DOCS } from './docs.ts';

const at = (text: string) =>
  complete({ source: Str.replace('|', '')(text), offset: Option.getOrThrow(Str.indexOf('|')(text)) });
const labels = (text: string) => Arr.map(at(text).items, (i) => i.label);

describe('complete', () => {
  it.each([
    ['preset "x"\nk|', ['kvPreferred']],
    ['preset "x"\npin s|', ['sm']],
    ['preset "x"\nlet big = 1\nub = bi|', ['big']],
    ['preset "x"\nub = count(gpus where to|', ['totalMib']],
    ['preset "x"\ndescription "co|"', []],
    ['preset "x" # co|', []],
    ['preset "x"\nub = gpus.|', []],
    ['preset "x"\nub = 51|', []],
  ])('%s offers %j (#176)', (text, expected) => assert.deepStrictEqual(labels(text), expected));

  it('a root that is a record offers its fields, a builtin its signature (#176)', () => {
    const cpu = labels('preset "x"\nub = cpu.|');
    assert.include(cpu, 'physicalCores');
    assert.include(cpu, 'logicalThreads');
    const count = Arr.findFirst(at('preset "x"\nub = cou|').items, (i) => i.label === 'count');
    assert.match(Option.getOrThrow(count).detail, /^count\(.+\) → number$/);
    assert.deepStrictEqual([at('preset "x"\nub = cou|').from, at('preset "x"\nub = cou|').to], [16, 19]);
  });

  it('a line start offers the statements then the objectives, a field its flag (#176)', () => {
    const start = at('preset "x"\n|').items;
    assert.deepStrictEqual(
      Arr.take(
        Arr.map(start, (i) => i.label),
        9,
      ),
      ['preset', 'description', 'let', 'pin', 'flag', 'env', 'sweep', 'score', 'ctxTarget'],
    );
    assert.deepStrictEqual(Arr.findFirst(at('sweep n|').items, (i) => i.label === 'ngl').pipe(Option.getOrThrow), {
      label: 'ngl',
      detail: '-ngl',
      flag: '-ngl',
    });
  });

  it('a let on its own line or after the cursor is not offered (#176)', () => {
    assert.notInclude(labels('let big = bi|'), 'big');
    assert.notInclude(labels('ub = bi|\nlet big = 1'), 'big');
  });

  it('items carry their doc, a field its flag (#193)', () => {
    const item = (text: string, label: string) =>
      Option.getOrThrow(Arr.findFirst(at(text).items, (i) => i.label === label));
    assert.match(item('preset "x"\nub = cou|', 'count').doc ?? '', /^The number of items/);
    assert.strictEqual(item('preset "x"\nub = gp|', 'gpus').doc, ROOT_DOCS.gpus);
    assert.strictEqual(item('preset "x"\np|', 'pin').doc, STATEMENT_DOCS.pin);
    assert.strictEqual(item('preset "x"\npin o|', 'ot').flag, '-ot');
    assert.isDefined(item('preset "x"\nub = count(gpus where i|', 'it').doc);
  });
});
