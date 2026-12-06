import { Array as Arr, Option, String as Str } from 'effect';
import { describe, expect, it } from 'vitest';
import { shuffledChoices } from '../order.ts';
import type { McqQuestion } from '../QualityDatasets.ts';
import { extractChoice, gradeMcq, mcqPrompt, PROMPT_VERSION } from './mcq.ts';

const stop = (content: string) => ({ content, finishReason: 'stop' });

const question = (choices: ReadonlyArray<string>, answer: number): McqQuestion => ({
  id: 'q1',
  question: 'Which planet is the largest?',
  choices,
  answer,
  category: null,
});

describe('PROMPT_VERSION', () => {
  it('is 2: the extraction no longer reads the first letter of a word', () => {
    expect(PROMPT_VERSION).toBe(2);
  });
});

describe('extractChoice', () => {
  it.each([
    ['Answer: B', 'B'],
    ['ANSWER: b', 'B'],
    ['Answer: **B**', 'B'],
    ['Answer: $B$', 'B'],
    ['Answer: \\boxed{B}', 'B'],
    ['Answer: $\\boxed{B}$', 'B'],
    ['answer :\tC', 'C'],
    ['Reasoning first.\nAnswer: D\n', 'D'],
  ])('reads %j as %s', (content, letter) => {
    expect(extractChoice(content, 'ABCD')).toBe(letter);
  });

  it('does not read the first letter of a word: "Answer: apple" is no answer, unparsed (v2)', () => {
    expect(extractChoice('Answer: apple', 'ABCD')).toBeNull();
    expect(extractChoice('Answer: Based on the above, C', 'ABCD')).toBeNull();
    expect(extractChoice('Answer: B because the rest fails', 'ABCD')).toBe('B');
    expect(extractChoice('Answer: C.', 'ABCD')).toBe('C');
    expect(extractChoice('Answer: D) the last one', 'ABCD')).toBe('D');
  });

  it('does not read a parenthesised letter (simple-evals does not either)', () => {
    expect(extractChoice('Answer: (B)', 'ABCD')).toBeNull();
  });

  it('keeps the last of two answers', () => {
    expect(extractChoice('Answer: A\nOn reflection, Answer: C', 'ABCD')).toBe('C');
  });

  it('refuses a letter that is not one of the options', () => {
    expect(extractChoice('Answer: E', 'ABCD')).toBeNull();
    expect(extractChoice('Answer: E', 'ABCDE')).toBe('E');
  });

  it('refuses a last answer outside the options even when an earlier one fits', () => {
    expect(extractChoice('Answer: A\nAnswer: J', 'ABCD')).toBeNull();
  });

  it('is null without an answer line', () => {
    expect(extractChoice('', 'ABCD')).toBeNull();
    expect(extractChoice('The answer is B', 'ABCD')).toBeNull();
  });
});

describe('gradeMcq', () => {
  it('is correct when the extracted letter is the expected one', () => {
    expect(gradeMcq(stop('Answer: B'), 'ABCD', 'B')).toEqual({ status: 'correct', extracted: 'B' });
  });

  it('is wrong with the extracted letter otherwise', () => {
    expect(gradeMcq(stop('Answer: C'), 'ABCD', 'B')).toEqual({ status: 'wrong', extracted: 'C' });
  });

  it('is unparsed without an extraction', () => {
    expect(gradeMcq(stop(''), 'ABCD', 'B')).toEqual({ status: 'unparsed', extracted: null });
    expect(gradeMcq(stop('Answer: E'), 'ABCD', 'B')).toEqual({ status: 'unparsed', extracted: null });
  });

  it('grades a reply without a finish reason by what it says', () => {
    expect(gradeMcq({ content: 'Answer: B', finishReason: null }, 'ABCD', 'A')).toEqual({
      status: 'wrong',
      extracted: 'B',
    });
  });

  it('is truncated whatever was extracted before the cut', () => {
    expect(gradeMcq({ content: 'Answer: B', finishReason: 'length' }, 'ABCD', 'B').status).toBe('truncated');
    expect(gradeMcq({ content: 'no answer', finishReason: 'length' }, 'ABCD', 'B').status).toBe('truncated');
  });

  it('is data-last callable', () => {
    expect(gradeMcq('ABCD', 'B')(stop('Answer: B')).status).toBe('correct');
  });
});

describe('mcqPrompt', () => {
  it('writes the simple-evals template for four options', () => {
    const { prompt, letters, expected } = mcqPrompt(question(['Mars', 'Jupiter', 'Venus', 'Earth'], 1), false);
    expect(letters).toBe('ABCD');
    expect(expected).toBe('B');
    expect(prompt).toBe(
      "Answer the following multiple choice question. The last line of your response should be of the following format: 'Answer: $LETTER' (without quotes) where LETTER is one of ABCD. Think step by step before answering.\n\n" +
        'Which planet is the largest?\n\n' +
        'A) Mars\nB) Jupiter\nC) Venus\nD) Earth',
    );
  });

  it('lists A) to J) for ten options', () => {
    const choices = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    const { prompt, letters, expected } = mcqPrompt(question(choices, 9), false);
    expect(letters).toBe('ABCDEFGHIJ');
    expect(expected).toBe('J');
    expect(prompt).toContain('where LETTER is one of ABCDEFGHIJ.');
    expect(Str.endsWith('\nI) i\nJ) j')(prompt)).toBe(true);
    expect(prompt).toContain('\n\nA) a\nB) b\n');
  });

  it('keeps the order of the choices without a shuffle', () => {
    const { prompt, expected } = mcqPrompt(question(['right', 'x', 'y', 'z'], 0), false);
    expect(Str.endsWith('A) right\nB) x\nC) y\nD) z')(prompt)).toBe(true);
    expect(expected).toBe('A');
  });

  it('shuffles by the id of the question and expects the letter where the right choice went', () => {
    const q = question(['right', 'x', 'y', 'z'], 0);
    const shuffled = shuffledChoices(q.id, q.choices);
    const { prompt, letters, expected } = mcqPrompt(q, true);
    expect(letters).toBe('ABCD');
    const block = Arr.join(
      Arr.map(shuffled.choices, (choice, i) => `${letters[i]}) ${choice}`),
      '\n',
    );
    expect(Str.endsWith(`\n\n${block}`)(prompt)).toBe(true);
    const position = Option.getOrThrow(Arr.findFirstIndex(shuffled.order, (original) => original === 0));
    expect(expected).toBe(letters[position]);
    // The letter named by `expected` is the right choice's line.
    expect(prompt).toContain(`${expected}) right`);
  });

  it('shuffles the same way every time and differs between ids across many questions', () => {
    const expecteds = new Set<string>();
    for (let i = 1; i <= 40; i++) {
      const q = { ...question(['right', 'x', 'y', 'z'], 0), id: `id${i}` };
      expect(mcqPrompt(q, true)).toEqual(mcqPrompt(q, true));
      expecteds.add(mcqPrompt(q, true).expected);
    }
    expect(expecteds.size).toBeGreaterThan(1);
  });

  it('is data-last callable', () => {
    const q = question(['Mars', 'Jupiter'], 0);
    expect(mcqPrompt(false)(q)).toEqual(mcqPrompt(q, false));
  });
});
