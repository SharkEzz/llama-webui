import { expect, test } from 'vitest';
import { readChatChunk, readChatEvent } from './chat.ts';

test('readChatEvent reads [DONE], an error, a chunk, and skips what is not JSON (#116)', () => {
  expect(readChatEvent('[DONE]')).toStrictEqual({ type: 'done' });
  expect(readChatEvent('not json')).toBe(null);
  expect(readChatEvent('{"error":{"code":500,"message":"boom","type":7}}')).toStrictEqual({
    type: 'error',
    error: { code: 500, message: 'boom' },
  });
  expect(readChatEvent('{"choices":[{"delta":{"content":"hi"}}]}')).toStrictEqual({
    type: 'chunk',
    chunk: { choices: [{ delta: { content: 'hi' } }] },
  });
});

test('readChatChunk keeps the fields of the right type, a delta survives timings that are not ones (#116)', () => {
  expect(
    readChatChunk({
      choices: [{ delta: { content: 'a', reasoning_content: null } }, { delta: { content: 3 } }, {}],
      timings: { prompt_n: 1 },
    }),
  ).toStrictEqual({ choices: [{ delta: { content: 'a', reasoning_content: null } }, { delta: {} }, {}] });
  const timings = { prompt_n: 1, prompt_per_second: 2, predicted_n: 3, predicted_per_second: 4, cache_n: 5 };
  expect(readChatChunk({ timings })).toStrictEqual({ timings });
  expect(readChatChunk(42)).toStrictEqual({});
});

test('readChatChunk keeps finish_reason at the choice level', () => {
  expect(readChatChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })).toStrictEqual({
    choices: [{ delta: {}, finish_reason: 'length' }],
  });
  expect(readChatChunk({ choices: [{ delta: { content: 'a' }, finish_reason: null }] })).toStrictEqual({
    choices: [{ delta: { content: 'a' }, finish_reason: null }],
  });
  expect(readChatChunk({ choices: [{ delta: {}, finish_reason: 3 }] })).toStrictEqual({ choices: [{ delta: {} }] });
  expect(readChatChunk({ choices: [{ finish_reason: 'stop' }] })).toStrictEqual({
    choices: [{ finish_reason: 'stop' }],
  });
});

test('an event is read field by field: one of another type is left out, the text kept', () => {
  const counts = { prompt_n: 1, prompt_per_second: 2, predicted_n: 3, predicted_per_second: 4 };
  expect(
    readChatChunk({ choices: [{ delta: { content: 'Hi', reasoning_content: 3 } }], timings: { prompt_n: 'x' } }),
  ).toStrictEqual({ choices: [{ delta: { content: 'Hi' } }] });
  expect(readChatChunk({ choices: [{ delta: 'x' }, 7], timings: { ...counts, cache_n: 'x' } })).toStrictEqual({
    choices: [{}, {}],
    timings: counts,
  });
  expect(readChatChunk({ choices: 'x', timings: 5 })).toStrictEqual({});
});

test('the timings keep their optional counts', () => {
  const timings = {
    prompt_n: 1,
    prompt_per_second: 2,
    predicted_n: 3,
    predicted_per_second: 4,
    cache_n: 5,
    draft_n: 6,
    draft_n_accepted: 7,
  };
  expect(readChatChunk({ timings })).toStrictEqual({ timings });
});
