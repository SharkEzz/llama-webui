import { Array as Arr, Order, Record as Rec } from 'effect';
import { assert, describe, it } from 'vitest';
import { OBJECTIVES, STATEMENT_WORDS } from './ast.ts';
import { ROOT_STAGES } from './context.ts';
import { OBJECTIVE_DOCS, ROOT_DOCS, STATEMENT_DOCS } from './docs.ts';
import { SIGNATURES } from './signatures.ts';

const sorted = (names: ReadonlyArray<string>) => Arr.sort(names, Order.String);

describe('docs', () => {
  it('every root has a doc, and only the roots (#193)', () => {
    assert.deepStrictEqual(sorted(Rec.keys(ROOT_DOCS)), sorted(Rec.keys(ROOT_STAGES)));
  });

  it('every statement and objective has a doc (#193)', () => {
    assert.deepStrictEqual(sorted(Rec.keys(STATEMENT_DOCS)), sorted(STATEMENT_WORDS));
    assert.deepStrictEqual(sorted(Rec.keys(OBJECTIVE_DOCS)), sorted(OBJECTIVES));
  });

  it.each([
    ...Rec.toEntries(STATEMENT_DOCS),
    ...Rec.toEntries(OBJECTIVE_DOCS),
    ...Rec.toEntries(ROOT_DOCS),
    ...Rec.toEntries(Rec.map(SIGNATURES, (s) => s.doc)),
  ])('the doc of %s is one sentence (#193)', (_, doc) => {
    assert.match(doc, /^[A-Z`].*\.$/s);
    assert.notInclude(doc, '\n');
    assert.isAtMost(doc.length, 200);
  });
});
