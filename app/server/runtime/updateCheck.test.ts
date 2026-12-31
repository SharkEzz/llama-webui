import { assert, describe, it } from '@effect/vitest';
import { Option } from 'effect';
import { isCheckDue } from './updateCheck.ts';

describe('isCheckDue', () => {
  /** Whether a check is due at 1000, an answer being good for 100 and a failure for 10. */
  const due = (answered: number | null, failed: number | null) =>
    isCheckDue({
      last: { answered: Option.fromNullishOr(answered), failed: Option.fromNullishOr(failed) },
      freshMs: 100,
      failedMs: 10,
      now: 1000,
    });

  it('without any check, or once the last answer and the last failure are both old enough', () => {
    assert.isTrue(due(null, null));
    assert.isTrue(due(900, null));
    assert.isFalse(due(901, null));
    assert.isTrue(due(null, 990));
    // A failure holds the next look back even when the answer before it is old.
    assert.isFalse(due(900, 991));
    assert.isFalse(due(901, 990));
  });
});
