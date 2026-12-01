import { assert, describe, it } from 'vitest';
import { compile } from './checker.ts';
import { renamed } from './rename.ts';
import { randomNames } from './testing/generate.ts';

describe('renamed', () => {
  it('a source is renamed in place, every other character kept (#176)', () => {
    assert.strictEqual(
      renamed({ source: 'preset "A"\nub = 512\n', name: 'A (copy)' }),
      'preset "A (copy)"\nub = 512\n',
    );
    assert.strictEqual(
      renamed({ source: '# mine\npreset   "A" # x\n', name: 'say "hi" \\ bye' }),
      '# mine\npreset   "say \\"hi\\" \\\\ bye" # x\n',
    );
    assert.strictEqual(renamed({ source: 'ub = 512\n', name: 'B' }), 'preset "B"\nub = 512\n');
  });

  it('a source with Windows line ends and accents is renamed on the right line (#176)', () => {
    assert.strictEqual(
      renamed({ source: '# été\r\npreset "Été"\r\nub = 512\r\n', name: 'Été (copy)' }),
      '# été\r\npreset "Été (copy)"\r\nub = 512\r\n',
    );
  });

  it('a renamed source compiles to its new name, whatever the name (#176)', () => {
    for (const name of randomNames(200))
      assert.strictEqual(compile(renamed({ source: 'preset "A"\nub = 512', name })).name, name, `name ${name}`);
  });
});
