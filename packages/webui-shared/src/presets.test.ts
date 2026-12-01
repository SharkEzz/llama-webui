import { Schema } from 'effect';
import { assert, describe, it } from 'vitest';
import { isPresetUrl, PresetFetchRequest, slugOf } from './presets.ts';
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

describe('a preset URL', () => {
  it.each([
    ['https://raw.githubusercontent.com/o/r/main/p/a.preset', true],
    ['https://gist.githubusercontent.com/u/abc123/raw/def/a.preset', true],
    ['https://gist.githubusercontent.com/u/abc123/raw', true],
    ['http://raw.githubusercontent.com/o/r/main/a.preset', false],
    ['https://github.com/o/r/blob/main/a.preset', false],
    ['https://gist.github.com/u/abc123', false],
    ['https://raw.githubusercontent.com:8443/o/r/main/a.preset', false],
    ['https://user@raw.githubusercontent.com/o/r/main/a.preset', false],
    ['https://raw.githubusercontent.com.evil.example/a.preset', false],
    ['http://192.168.0.5/a.preset', false],
    ['not a url', false],
  ])('only a raw GitHub or gist link is fetched: %s (#176)', (url, ok) => assert.strictEqual(isPresetUrl(url), ok));

  it('a refused link says which links are fetched (#176)', () => {
    const decode = Schema.decodeUnknownExit(PresetFetchRequest);
    assert.isTrue(decode({ url: 'https://raw.githubusercontent.com/o/r/main/a.preset' })._tag === 'Success');
    const refused = String(decode({ url: 'https://github.com/o/r/blob/main/a.preset' }));
    assert.include(
      refused,
      'Invalid URL: expected a raw GitHub or gist link (https://raw.githubusercontent.com/… or https://gist.githubusercontent.com/…)',
    );
    assert.isTrue(decode({ url: `https://raw.githubusercontent.com/${'a'.repeat(2048)}` })._tag === 'Failure');
  });
});
