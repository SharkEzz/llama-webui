import { compile } from '@llama-webui/presets';
import { Array as Arr, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { reviewOf, sourceOf } from './importFile';

describe('importing a preset file', () => {
  it('a byte order mark and Windows line ends give the same preset (#176)', () => {
    const plain = 'preset "A"\nub = 512\n';
    const windows = Result.getOrThrow(sourceOf('﻿preset "A"\r\nub = 512\r\n'));
    assert.deepStrictEqual(compile(windows).diagnostics, []);
    assert.deepStrictEqual(reviewOf(windows).sets, reviewOf(plain).sets);
    assert.strictEqual(reviewOf(windows).name, 'A');
  });

  it.each([
    ['', 'is empty'],
    ['   \n', 'is empty'],
    ['preset "A"\n\u0000', 'is not a text file'],
    [`preset "A"\n# ${'x'.repeat(65_536)}`, 'is too long for a preset (65536 characters at most)'],
  ])('a file that is not a preset is refused before any request (#176)', (text, reason) =>
    assert.deepStrictEqual(sourceOf(text), Result.fail(reason)),
  );

  it('the review tells what a preset sets and whether it may come in (#176)', () => {
    const ok = reviewOf(
      'preset "A"\ndescription "d"\npin sm = tensor\nflag "--jinja"\nenv "GGML_CUDA_P2P" = 1\nsweep ub = [512]',
    );
    assert.deepStrictEqual(ok.sets, { pins: ['sm'], flags: ['--jinja'], env: ['GGML_CUDA_P2P'], sweeps: ['ub'] });
    assert.strictEqual(ok.description, 'd');
    assert.isTrue(ok.acceptable);
    const refused = reviewOf('preset "A"\nflag "--alias" = "x"');
    assert.deepStrictEqual(
      Arr.map(refused.refusals, (r) => r.name),
      ['--alias'],
    );
    assert.isFalse(refused.acceptable);
    assert.isFalse(reviewOf('preset "A"\nub = nope').acceptable);
    assert.isTrue(reviewOf('preset "A"\nlet a = 1').acceptable); // a warning never stops an import
  });
});
