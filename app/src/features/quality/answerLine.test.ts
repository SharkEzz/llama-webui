import { describe, expect, it } from 'vitest';
import { replyLabel, splitAtAnswer } from './answerLine';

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

  it('skips an answer line without a letter, as the grader does', () => {
    expect(splitAtAnswer('Answer: B\nThen: Answer: maybe')).toEqual({
      before: '',
      line: 'Answer: B',
      after: '\nThen: Answer: maybe',
    });
    expect(splitAtAnswer('Answer: perhaps C')).toBeNull();
  });

  it('reads a letter in LaTeX as the grader does', () => {
    expect(splitAtAnswer('so\nAnswer: $\\boxed{D}$')?.line).toBe('Answer: $\\boxed{D}$');
  });

  it('matches any case', () => {
    expect(splitAtAnswer('so ANSWER: b')?.line).toBe('so ANSWER: b');
  });
});

describe('replyLabel', () => {
  it('says what the grader made of a reply from its outcome, not from the stored text', () => {
    expect(replyLabel('', 'error')).toBe('No reply');
    expect(replyLabel('fetch failed', 'error')).toBe('Request failed');
    expect(replyLabel('I think it is B.', 'unparsed')).toBe('No answer line the grader could read');
    expect(replyLabel('… long reasoning, its end cut', 'truncated')).toBe('Cut by max tokens');
    // A reply stored before its end was kept: the answer line is gone from the text, not from the grading.
    expect(replyLabel('… [no answer line left]', 'correct')).toBe('Reply');
    expect(replyLabel('Answer: B', 'wrong')).toBe('Reply');
  });
});
