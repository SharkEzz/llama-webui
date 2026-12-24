import { expect, test } from 'vitest';
import { contextOverflow, parseLlamaError } from './errors.ts';

test('contextOverflow reads the sizes from the fields, else from the message', () => {
  expect(contextOverflow({ type: 'exceed_context_size_error', n_prompt_tokens: 9000, n_ctx: 8192 })).toStrictEqual({
    promptTokens: 9000,
    contextTokens: 8192,
  });
  const message = 'the request exceeds the available context size (9000 tokens), try increasing it (8192 tokens)';
  expect(contextOverflow({ type: 'exceed_context_size_error', message })).toStrictEqual({
    promptTokens: 9000,
    contextTokens: 8192,
  });
  expect(contextOverflow({ type: 'exceed_context_size_error' })).toStrictEqual({
    promptTokens: null,
    contextTokens: null,
  });
  expect(contextOverflow({ type: 'server_error', message })).toBe(null);
});

test('parseLlamaError keeps only a JSON error object', () => {
  expect(parseLlamaError('{"error":{"message":"x"}}')).toStrictEqual({ message: 'x' });
  expect(parseLlamaError('{"error":"x"}')).toBe(null);
  expect(parseLlamaError('null')).toBe(null);
  expect(parseLlamaError('<html>')).toBe(null);
});

test('parseLlamaError reads each field on its own: one of another type is left out, the others kept', () => {
  const body = JSON.stringify({
    error: { code: '400', message: 'too long', type: 7, n_prompt_tokens: 9000, n_ctx: null },
  });
  expect(parseLlamaError(body)).toStrictEqual({ message: 'too long', n_prompt_tokens: 9000 });
  expect(parseLlamaError('{"error":{"message":["x"]}}')).toStrictEqual({});
});
