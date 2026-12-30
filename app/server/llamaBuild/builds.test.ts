import { assert, describe, it } from '@effect/vitest';
import type { LlamaBuildRecord } from '@llama-webui/shared';
import { Array as Arr, String as Str } from 'effect';
import { buildId, outdated } from './builds.ts';

/** Builds newest first, one per letter: `g` runs, `x` does not. */
const made = (letters: string): ReadonlyArray<LlamaBuildRecord> =>
  Arr.map(Str.split(letters, ''), (letter, i) => ({
    id: `${letter}${i}`,
    version: { id: '', tag: null, number: 1, title: '', at: 0 },
    values: {},
    at: -i,
    durationMs: 0,
    sizeBytes: 0,
    error: letter === 'x' ? 'broken' : null,
  }));

describe('the builds kept (#253)', () => {
  it('the last three that run, the one in use whatever its age, and a broken one until the next', () => {
    const none = () => false;
    assert.deepStrictEqual(outdated(none)(made('ggg')), []);
    assert.deepStrictEqual(outdated(none)(made('ggggg')), ['g3', 'g4']);
    assert.deepStrictEqual(outdated((id) => id === 'g4')(made('ggggg')), ['g3']);
    assert.deepStrictEqual(outdated(none)(made('xggg')), []);
    assert.deepStrictEqual(outdated(none)(made('gxgxg')), ['x1', 'x3']);
  });

  it('an id tells the version and the time', () => {
    assert.strictEqual(buildId({ number: 13811, at: Date.UTC(2026, 11, 30, 7, 44, 54) }), 'b13811-20261230-074454');
  });
});
