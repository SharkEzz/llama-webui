import { expect, test } from 'vitest';
import { formatArgs, parseArgs, parseEnv } from './argsText';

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

test('tensor overrides separated by commas are one argument, however they are spaced (#271)', () => {
  const args = ['-ot', 'blk\\.(1|2)\\.=CUDA0,exps=CPU', '-c', '4096'];
  for (const value of [
    '"blk\\.(1|2)\\.=CUDA0,exps=CPU"',
    '"blk\\.(1|2)\\.=CUDA0, exps=CPU,"',
    '"blk\\.(1|2)\\.=CUDA0", exps=CPU',
    '"blk\\.(1|2)\\.=CUDA0",\n  exps=CPU',
  ])
    expect(parseArgs(`-ot ${value}\n-c 4096`)).toEqual(args);
  expect(parseArgs(formatArgs(args))).toEqual(args);
  expect(parseArgs('-ot "a=CPU')).toEqual({ error: 'unclosed quote' });
});
