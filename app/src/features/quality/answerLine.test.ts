import { describe, expect, it } from 'vitest';
import { splitAtAnswer } from './answerLine';

describe('splitAtAnswer', () => {
  it('splits around the answer line', () => {
    expect(splitAtAnswer('Reasoning…\n\nAnswer: **C**')).toEqual({
      before: 'Reasoning…\n\n',
      line: 'Answer: **C**',
      after: '',
    });
  });

  it('takes the last of two answer lines', () => {
    expect(splitAtAnswer('Answer: A\nWait.\nAnswer: B\nDone.')).toEqual({
      before: 'Answer: A\nWait.\n',
      line: 'Answer: B',
      after: '\nDone.',
    });
  });

  it('is null without an answer line', () => {
    expect(splitAtAnswer('No letter here.')).toBeNull();
  });

  it('matches any case', () => {
    expect(splitAtAnswer('so ANSWER: b')?.line).toBe('so ANSWER: b');
  });
});
