import { expect, test } from 'vitest';
import { parseEnv } from './argsText';

test('variables, one per line: the empty lines ignored, the line of a mistake named', () => {
  expect(parseEnv('A=1\n\n B=x=y ')).toEqual({ A: '1', B: 'x=y' });
  expect(parseEnv('A=1\nB')).toEqual({ error: 'line 2: expected KEY=value' });
  expect(parseEnv('A-B=1')).toEqual({ error: 'line 1: invalid variable name “A-B”' });
});

test('a variable that stands for a reserved flag is a mistake, as the flag is in the arguments (#187)', () => {
  expect(parseEnv('A=1\nLLAMA_ARG_MODEL_DRAFT=/m/d.gguf')).toEqual({
    error: 'line 2: LLAMA_ARG_MODEL_DRAFT: --model-draft is managed by llama-webui (use the profile fields)',
  });
  expect(parseEnv('LLAMA_ARG_CTX_SIZE=4096')).toEqual({ LLAMA_ARG_CTX_SIZE: '4096' });
});
