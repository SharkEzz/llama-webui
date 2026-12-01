import { assert, describe, it } from 'vitest';
import { envDiagnostics, envRanges } from './envCode';

describe('envRanges', () => {
  it('keys, equals and values are toned; a malformed line is one range', () => {
    assert.deepStrictEqual(envRanges('A=1\nbad\n'), [
      { from: 0, to: 1, tone: 'envKey' },
      { from: 1, to: 2, tone: 'envEq' },
      { from: 4, to: 7, tone: 'envBad' },
    ]);
  });
});

describe('envDiagnostics', () => {
  it('each malformed line is an error over that line', () => {
    assert.deepStrictEqual(envDiagnostics('A=1\nbad\n1X=2'), [
      { from: 4, to: 7, severity: 'error', message: 'expected KEY=value' },
      { from: 8, to: 12, severity: 'error', message: 'invalid variable name “1X”' },
    ]);
  });
});
