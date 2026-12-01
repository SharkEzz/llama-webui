import { Schema } from 'effect';
import { assert, describe, it } from 'vitest';
import { slugOf } from './presets.ts';
import { PresetRef } from './tuning.ts';

describe('slugOf', () => {
  it.each([
    ['Coding agent', 'coding-agent'],
    ['  Agent & RAG  ', 'agent-rag'],
    ['Été 2026', 'ete-2026'],
    ['🎯', 'preset'],
    ['a'.repeat(80), 'a'.repeat(48)],
    [`x - ${'y'.repeat(60)}`, `x-${'y'.repeat(46)}`],
  ])('the slug of %s is %s (#176)', (name, slug) => assert.strictEqual(slugOf(name), slug));

  it('a slug is a preset reference (#176)', () => {
    for (const name of ['Coding agent', '🎯', 'a'.repeat(80), '--x--']) {
      assert.isTrue(Schema.is(PresetRef)(slugOf(name)), name);
    }
  });
});
