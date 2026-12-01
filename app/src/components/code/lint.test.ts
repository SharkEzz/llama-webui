import { assert, describe, it } from 'vitest';
import { toCmDiagnostics } from './lint';

describe('toCmDiagnostics', () => {
  it('diagnostics past the end are clamped, never thrown (#176)', () => {
    const [inside, past] = toCmDiagnostics(
      [
        { from: 8, to: 20, severity: 'error', message: 'x' },
        { from: 30, to: 40, severity: 'warning', message: 'y' },
      ],
      10,
    );
    assert.deepInclude(inside, { from: 8, to: 10, severity: 'error', message: 'x' });
    assert.deepInclude(past, { from: 10, to: 10, severity: 'warning', message: 'y' });
  });
});
