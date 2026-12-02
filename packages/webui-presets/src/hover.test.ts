import { Option, Record as Rec, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { compile } from './checker.ts';
import { OBJECTIVE_DOCS, ROOT_DOCS, STATEMENT_DOCS } from './docs.ts';
import { formatExpr } from './format.ts';
import { hoverAt } from './hover.ts';
import { CHECK, SYNTAX } from './testing/sources.ts';

const sourceOf = (text: string) => Str.replace('|', '')(text);
const at = (text: string) => hoverAt(compile(sourceOf(text)), Option.getOrThrow(Str.indexOf('|')(text)));
/** The word under the hover, as the source has it. */
const word = (text: string) =>
  Option.match(at(text), { onNone: () => '', onSome: (h) => Str.slice(h.from, h.to)(sourceOf(text)) });

describe('hoverAt', () => {
  it.each([
    ['a statement', 'pre|set "x"', 'preset', STATEMENT_DOCS.preset, null],
    ['an objective', 'preset "x"\nctx|Target = 4096', 'ctxTarget: number or unlimited', OBJECTIVE_DOCS.ctxTarget, null],
    ['a pinned field', 'preset "x"\npin o|t = []', 'ot: list of strings', null, '-ot'],
    ['a pin taking words', 'preset "x"\npin n|gl = all', 'ngl: number or all or auto', null, '-ngl'],
    ['a swept field', 'preset "x"\nsweep u|b = [512]', 'ub: number', null, '-ub'],
    ['a flag', 'preset "x"\nflag "--jin|ja"', 'flag "--jinja"', null, '--jinja'],
    ['a variable', 'preset "x"\nenv "GGML_C|UDA_P2P" = 1', 'env "GGML_CUDA_P2P"', null, null],
    ['a let', 'preset "x"\nlet n|n = count(gpus)\nub = nn', 'let nn: number', '= count(gpus)', null],
    ['a builtin', 'preset "x"\nub = cou|nt(gpus)', 'count(list) → number', 'The number of items', null],
    ['a let read', 'preset "x"\nlet nn = count(gpus)\nub = n|n', 'let nn: number', '= count(gpus)', null],
    ['a root', 'preset "x"\nub = count(gp|us)', 'gpus: list', ROOT_DOCS.gpus, null],
    ['a field', 'preset "x"\nub = model.blockC|ount', 'blockCount: number', null, null],
    ['it', 'preset "x"\nub = count(gpus where i|t.totalMib > 0)', 'it: record', 'item', null],
    ['a bare field of it', 'preset "x"\nub = count(gpus where totalM|ib > 0)', 'totalMib: number', null, null],
    ['an operator', 'preset "x"\nub = 1 |+ 2', 'number', null, null],
    ['a list', 'preset "x"\nsweep ub = [512,| 2048]', 'list of numbers', null, null],
  ])('%s tells what it is (#193)', (_, text, title, doc, flag) => {
    const h = Option.getOrThrow(at(text));
    assert.strictEqual(h.title, title);
    if (doc === null) assert.isTrue(Option.isNone(h.doc));
    else assert.include(Option.getOrThrow(h.doc), doc ?? '');
    assert.deepStrictEqual(h.flag, Option.fromNullishOr(flag));
  });

  it('a name is what the checker reads: the field before a let, the root before a refused let (#193)', () => {
    const shadowed = Option.getOrThrow(at('preset "x"\nlet totalMib = 5\nub = count(gpus where totalM|ib > 0)'));
    assert.strictEqual(shadowed.title, 'totalMib: number');
    assert.isTrue(Option.isNone(shadowed.doc));
    const root = Option.getOrThrow(at('preset "x"\nlet gpus = 1\nub = count(gp|us)'));
    assert.strictEqual(root.title, 'gpus: list');
    assert.deepStrictEqual(root.doc, Option.some(ROOT_DOCS.gpus));
  });

  it('a field of the item that takes words is told, a word is not (#193)', () => {
    assert.match(Option.getOrThrow(at('preset "x"\nub = count(devices where ro|le == gpu)')).title, /^role: /);
    assert.isTrue(Option.isNone(at('preset "x"\nub = count(devices where role == gp|u)')));
  });

  it.each([
    ['a builtin', 'preset "x"\nub = cou|nt(gpus)', 'count'],
    ['a field', 'preset "x"\nub = model.blockC|ount', 'blockCount'],
    ['a let read', 'preset "x"\nlet nn = 1\nub = n|n', 'nn'],
    ['a statement', 'preset "x"\nsco|re = tg', 'score'],
    ['a flag', 'preset "x"\nflag "--jin|ja"', '"--jinja"'],
  ])('the range of %s is its word (#193)', (_, text, expected) => assert.strictEqual(word(text), expected));

  it('after a BOM, a tab and \\r\\n the range is on the word (#193)', () => {
    assert.strictEqual(word('﻿preset "x"\r\n\tub = cou|nt(gpus)'), 'count');
    assert.strictEqual(word('﻿pre|set "x"\r\n'), 'preset');
  });

  it.each([
    ['a number', 'preset "x"\nub = 1|2'],
    ['a word', 'preset "x"\nkvPreferred = q|8_0'],
    ['a comment', 'preset "x" # gp|us'],
    ['a string', 'preset "x"\ndescription "cou|nt"'],
    ['a blank line', 'preset "x"\n|\nub = 1'],
    ['an unknown builtin', 'preset "x"\nub = nope|(1)'],
  ])('nothing in %s (#193)', (_, text) => assert.isTrue(Option.isNone(at(text))));

  it('an error elsewhere or here never throws (#193)', () => {
    for (const source of [...Rec.values(SYNTAX), ...Rec.values(CHECK)]) {
      const compiled = compile(source);
      for (let offset = 0; offset <= source.length; offset++) {
        assert.doesNotThrow(() => hoverAt(compiled, offset));
      }
    }
  });

  it.each([
    ['a let where bound', 'preset "x"\nlet n|n = count(gpus)\nub = nn', 'count(gpus)'],
    ['a let read', 'preset "x"\nlet nn = 1\nub = n|n', 'nn'],
    ['a flag name', 'preset "x"\nflag "-n|p" = count(gpus)', 'count(gpus)'],
    ['a pin field', 'preset "x"\npin n|gl = 99', '99'],
    ['an objective', 'preset "x"\nu|b = 512', '512'],
    ['a builtin', 'preset "x"\nub = cou|nt(gpus)', 'count(gpus)'],
    ['a member', 'preset "x"\nub = model.blockC|ount', 'model.blockCount'],
    ['a root', 'preset "x"\nub = count(gp|us)', 'gpus'],
    ['the whole pipe', 'preset "x"\nub = count(gpus whe|re totalMib > 0)', 'gpus where totalMib > 0'],
    ['inside a pipe body', 'preset "x"\nub = count(gpus where totalM|ib > 0)', null],
    ['an operator inside a pipe body', 'preset "x"\nub = count(gpus where totalMib >| 0)', null],
    ['a statement word', 'preset "x"\np|in ngl = 99', null],
    ['a flag without value', 'preset "x"\nflag "--ji|nja"', null],
    ['untyped', 'preset "x"\nub = count(nop|e)', null],
  ])('the expression a hover evaluates: %s (#193)', (_, text, expected) => {
    const expr = Option.flatMap(at(text), (h) => h.expr);
    assert.strictEqual(Option.match(expr, { onNone: () => null, onSome: formatExpr }), expected);
  });

  it.each([
    [
      'a flag name',
      'preset "x"\nflag "--nu|ma" = "distribute" when count(gpus) > 1',
      '"distribute"',
      'count(gpus) > 1',
    ],
    ['a variable name', 'preset "x"\nenv "N|" = 1 when count(gpus) > 1', '1', 'count(gpus) > 1'],
    ['a pin field', 'preset "x"\npin n|gl = 99 when count(gpus) > 1', '99', 'count(gpus) > 1'],
    ['a sweep field', 'preset "x"\nsweep n|gl = [1, 2] when count(gpus) > 1', '[1, 2]', 'count(gpus) > 1'],
    ['no guard', 'preset "x"\npin n|gl = 99', '99', null],
    ['the expression itself', 'preset "x"\nenv "N" = cou|nt(gpus) when count(gpus) > 1', 'count(gpus)', null],
    ['inside the guard', 'preset "x"\nenv "N" = 1 when cou|nt(gpus) > 1', 'count(gpus)', null],
    ['a guard that does not check', 'preset "x"\nenv "N|" = 1 when count(nope) > 1', null, null],
  ])('the guard a hover evaluates before the value: %s (#193)', (_, text, expr, when) => {
    const shown = (e: Option.Option<Parameters<typeof formatExpr>[0]>) =>
      Option.match(e, { onNone: () => null, onSome: formatExpr });
    const hover = at(text);
    assert.strictEqual(shown(Option.flatMap(hover, (h) => h.expr)), expr);
    assert.strictEqual(shown(Option.flatMap(hover, (h) => h.when)), when);
  });
});
