import { assert, describe, it } from '@effect/vitest';
import { dyingWithUs, withoutSetpriv } from './setpriv.ts';

describe('setpriv', () => {
  it('the command of a program is found again behind it, its own -- kept', () => {
    const argv = ['llama-server', '-m', 'a.gguf', '--', 'x'];
    assert.deepStrictEqual(dyingWithUs(argv), ['setpriv', '--pdeathsig', 'KILL', '--', ...argv]);
    assert.deepStrictEqual(withoutSetpriv(dyingWithUs(argv)), argv);
    // Started without it: as it is.
    assert.deepStrictEqual(withoutSetpriv(argv), argv);
  });
});
