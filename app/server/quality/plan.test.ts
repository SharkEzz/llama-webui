import { Array as Arr } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_LIMIT,
  cutContent,
  etaOf,
  itemKey,
  itemPlan,
  maxTokensOf,
  requestBody,
  slotContextOf,
  totalSlotsOf,
} from './plan.ts';
import type { McqQuestion } from './QualityDatasets.ts';

const question = (id: string): McqQuestion => ({
  id,
  question: `Question ${id}?`,
  choices: ['one', 'two'],
  answer: 0,
  category: null,
});

describe('itemPlan', () => {
  it('asks every question once per sample, sample by sample', () => {
    const plan = itemPlan({ questions: [question('a'), question('b')], samples: 2, kept: new Set() });
    expect(Arr.map(plan, (p) => [p.question.id, p.sample])).toEqual([
      ['a', 0],
      ['b', 0],
      ['a', 1],
      ['b', 1],
    ]);
  });

  it('leaves out the items already kept', () => {
    const plan = itemPlan({
      questions: [question('a'), question('b')],
      samples: 2,
      kept: new Set([itemKey({ questionId: 'a', sample: 0 }), itemKey({ questionId: 'b', sample: 1 })]),
    });
    expect(Arr.map(plan, (p) => [p.question.id, p.sample])).toEqual([
      ['b', 0],
      ['a', 1],
    ]);
  });
});

describe('the props of the server', () => {
  it('reads the slots and the slot context when they are positive integers', () => {
    const props = { total_slots: 4, default_generation_settings: { n_ctx: 8192, params: {} } };
    expect([totalSlotsOf(props), slotContextOf(props)]).toEqual([4, 8192]);
  });

  it('gives null for what is missing or not a count', () => {
    expect([totalSlotsOf({}), slotContextOf({})]).toEqual([null, null]);
    expect(totalSlotsOf({ total_slots: 0 })).toBeNull();
    expect(totalSlotsOf({ total_slots: 1.5 })).toBeNull();
    expect(slotContextOf({ default_generation_settings: 'n/a' })).toBeNull();
    expect(slotContextOf({ default_generation_settings: [4096] })).toBeNull();
  });
});

describe('maxTokensOf', () => {
  it('takes the run’s setting first', () => {
    expect(maxTokensOf({ benchmark: 'mmlu-pro', sampling: { maxTokens: 100 }, slotContext: 50 })).toBe(100);
  });

  it('caps the benchmark’s default by the slot’s context when it is known', () => {
    expect(maxTokensOf({ benchmark: 'mmlu-pro', sampling: {}, slotContext: 4096 })).toBe(4096);
    expect(maxTokensOf({ benchmark: 'mmlu-pro', sampling: {}, slotContext: 65_536 })).toBe(16_384);
    expect(maxTokensOf({ benchmark: 'gpqa-diamond', sampling: {}, slotContext: null })).toBe(16_384);
  });
});

describe('requestBody', () => {
  it('sends the prompt, a stream and max_tokens, with no sampling key unless set', () => {
    expect(requestBody({ prompt: 'Q?', maxTokens: 10, sampling: {} })).toEqual({
      messages: [{ role: 'user', content: 'Q?' }],
      stream: true,
      max_tokens: 10,
    });
  });

  it('adds temperature and seed when set, a temperature of 0 included', () => {
    expect(requestBody({ prompt: 'Q?', maxTokens: 10, sampling: { temperature: 0, seed: 7 } })).toEqual({
      messages: [{ role: 'user', content: 'Q?' }],
      stream: true,
      max_tokens: 10,
      temperature: 0,
      seed: 7,
    });
  });
});

describe('cutContent', () => {
  it('keeps a reply within the limit as it is', () => {
    expect(cutContent('Answer: A', 9)).toBe('Answer: A');
  });

  it('cuts at the limit in bytes, never inside a character', () => {
    expect(cutContent('abcdef', 4)).toBe('abcd');
    // `é` is 2 bytes, `😀` 4: a cut that would split one leaves it out.
    expect(cutContent('aé', 2)).toBe('a');
    expect(cutContent('a😀b', 4)).toBe('a');
    expect(cutContent('a😀b', 5)).toBe('a😀');
    const long = Arr.join(Arr.replicate('é', 5000), '');
    expect(new TextEncoder().encode(cutContent(long, CONTENT_LIMIT))).toHaveLength(8192);
  });
});

describe('etaOf', () => {
  it('is null before the first finished item', () => {
    expect(etaOf({ elapsedMs: 1000, finished: 0, remaining: 10 })).toBeNull();
  });

  it('applies the pace so far to the items left', () => {
    expect(etaOf({ elapsedMs: 1000, finished: 4, remaining: 6 })).toBe(1500);
    expect(etaOf({ elapsedMs: 1000, finished: 4, remaining: 0 })).toBe(0);
  });
});
