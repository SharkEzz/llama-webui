import { Array as Arr, Option, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { shuffledChoices } from '../order.ts';
import type { McqQuestion } from '../QualityDatasets.ts';

/** The version of the prompts: a change to a template or to the extraction bumps it, so old results stay comparable. */
export const PROMPT_VERSION = 1;

/** The option letters, in order: a question has at most as many options as there are letters. */
const ALL_LETTERS = 'ABCDEFGHIJ';

/** The letter of the option at `index`. */
const letterAt = (index: number): string => Option.getOrElse(Str.charAt(index)(ALL_LETTERS), () => '');

/** What the reply is asked to look like, after simple-evals' `QUERY_TEMPLATE_MULTICHOICE`. */
const template = (letters: string): string =>
  `Answer the following multiple choice question. The last line of your response should be of the following format: 'Answer: $LETTER' (without quotes) where LETTER is one of ${letters}. Think step by step before answering.`;

/**
 * A question's choices as the model is shown them: `shuffle` puts them in the order of `shuffledChoices` (GPQA stores
 * the right one first), `letters[i]` names `choices[i]`, `expected` is the letter of the right one.
 */
export const shownChoices: {
  (shuffle: boolean): (q: McqQuestion) => { choices: ReadonlyArray<string>; letters: string; expected: string };
  (q: McqQuestion, shuffle: boolean): { choices: ReadonlyArray<string>; letters: string; expected: string };
} = dual(2, (q: McqQuestion, shuffle: boolean) => {
  const shown = shuffle
    ? shuffledChoices(q.id, q.choices)
    : { choices: q.choices, order: Arr.makeBy(q.choices.length, (i) => i) };
  const position = Arr.findFirstIndex(shown.order, (original) => original === q.answer);
  return {
    choices: shown.choices,
    letters: Str.slice(0, shown.choices.length)(ALL_LETTERS),
    expected: Option.match(position, { onNone: () => '', onSome: letterAt }),
  };
});

/** The request of a question, its choices as `shownChoices` shows them. */
export const mcqPrompt: {
  (shuffle: boolean): (q: McqQuestion) => { prompt: string; letters: string; expected: string };
  (q: McqQuestion, shuffle: boolean): { prompt: string; letters: string; expected: string };
} = dual(2, (q: McqQuestion, shuffle: boolean) => {
  const { choices, letters, expected } = shownChoices(q, shuffle);
  const lines = Arr.map(choices, (choice, i) => `${letterAt(i)}) ${choice}`);
  return { prompt: `${template(letters)}\n\n${q.question}\n\n${Arr.join(lines, '\n')}`, letters, expected };
});

/** simple-evals' `normalize_response`: these removals, in this order, each of every occurrence. */
const REMOVALS = [
  '**',
  '$\\boxed{',
  '}$',
  '\\$',
  '$\\text{',
  '$',
  '\\mathrm{',
  '\\{',
  '\\text',
  '\\(',
  '\\mathbf{',
  '{',
  '\\boxed',
] as const;

const normalized = (content: string): string =>
  Arr.reduce(REMOVALS, content, (text, removal) => Str.replaceAll(removal, '')(text));

const ANSWER_LINE = /Answer[ \t]*:[ \t]*\$?([A-J])\$?/gi;

/** The letter of the last `Answer: X` of a reply, upper-cased, when it is one of `letters`. */
export const extractChoice: {
  (letters: string): (content: string) => string | null;
  (content: string, letters: string): string | null;
} = dual(2, (content: string, letters: string): string | null => {
  const last = Arr.last(Arr.fromIterable(Str.matchAll(ANSWER_LINE)(normalized(content))));
  const letter = last._tag === 'Some' ? Str.toUpperCase(last.value[1] ?? '') : '';
  return letter !== '' && Str.includes(letter)(letters) ? letter : null;
});

export type McqStatus = 'correct' | 'wrong' | 'unparsed' | 'truncated';

/** The verdict on a reply: a reply cut by the token limit is `truncated` whatever it said before the cut. */
export const gradeMcq: {
  (
    letters: string,
    expected: string,
  ): (reply: { content: string; finishReason: string | null }) => {
    status: McqStatus;
    extracted: string | null;
  };
  (
    reply: { content: string; finishReason: string | null },
    letters: string,
    expected: string,
  ): {
    status: McqStatus;
    extracted: string | null;
  };
} = dual(
  3,
  (
    reply: { content: string; finishReason: string | null },
    letters: string,
    expected: string,
  ): { status: McqStatus; extracted: string | null } => {
    const extracted = extractChoice(reply.content, letters);
    if (reply.finishReason === 'length') {
      return { status: 'truncated', extracted };
    }
    if (extracted === null) {
      return { status: 'unparsed', extracted };
    }
    return { status: extracted === expected ? 'correct' : 'wrong', extracted };
  },
);
