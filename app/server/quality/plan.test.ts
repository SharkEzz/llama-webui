import { maxTokensOf } from '@llama-webui/shared';
import { Array as Arr, String as Str } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_LIMIT,
  HEAD,
  keepEnds,
  TAIL,
  etaOf,
  itemKey,
  itemPlan,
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
    expect(requestBody({ prompt: 'Q?', sample: 0, maxTokens: 10, sampling: {} })).toEqual({
      messages: [{ role: 'user', content: 'Q?' }],
      stream: true,
      max_tokens: 10,
    });
  });

  it('adds temperature and seed when set, a temperature of 0 included', () => {
    expect(requestBody({ prompt: 'Q?', sample: 0, maxTokens: 10, sampling: { temperature: 0, seed: 7 } })).toEqual({
      messages: [{ role: 'user', content: 'Q?' }],
      stream: true,
      max_tokens: 10,
      temperature: 0,
      seed: 7,
    });
  });

  it('gives each sample a seed of its own: the same one would give the same reply', () => {
    const seeds = (seed: number) =>
      Arr.map([0, 1, 2], (sample) => requestBody({ prompt: 'Q?', sample, maxTokens: 10, sampling: { seed } }).seed);
    expect(seeds(42)).toEqual([42, 43, 44]);
    // 4,294,967,295 asks llama-server for a random one: never reached by counting, kept when it is what was asked.
    expect(seeds(4_294_967_294)).toEqual([4_294_967_294, 0, 1]);
    expect(seeds(4_294_967_295)).toEqual([4_294_967_295, 4_294_967_295, 4_294_967_295]);
  });
});

describe('keepEnds', () => {
  it('keeps a reply within the limit as it is', () => {
    expect(keepEnds('Answer: A', { head: 4, tail: 5 })).toBe('Answer: A');
  });

  it('keeps the start, a marker of what was cut, and the end', () => {
    expect(keepEnds('abcdefghij', { head: 2, tail: 3 })).toBe('ab\n\n[… 5 bytes cut …]\n\nhij');
  });

  it('never cuts inside a character', () => {
    // `é` is 2 bytes, `😀` 4: a cut that would split one leaves it out.
    expect(keepEnds('aéé😀b', { head: 2, tail: 3 })).toBe('a\n\n[… 8 bytes cut …]\n\nb');
  });

  it('keeps the answer line of a long reply', () => {
    const long = `${Str.repeat(20_000)('x')}\nAnswer: **C**`;
    const kept = keepEnds(long, { head: HEAD, tail: TAIL });
    expect(Str.endsWith('Answer: **C**')(kept)).toBe(true);
    expect(kept).toContain('[… 11,822 bytes cut …]');
    expect(HEAD + TAIL).toBe(CONTENT_LIMIT);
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
