import { describe, expect, test } from 'vitest';
import { argsOfEnvironment, launchedArgs, serverCommand } from './serverArgs.ts';

test('serverCommand names the flags with dashes, as llama.cpp reads them, and leaves the values', () => {
  const argv = [
    'setpriv',
    '--',
    'llama-server',
    '-m',
    'my_model.gguf',
    '--n_cpu_moe',
    '2',
    '--override_tensor=a_b=CPU',
  ];
  expect(serverCommand(argv)).toStrictEqual({
    binary: 'llama-server',
    args: ['-m', 'my_model.gguf', '--n-cpu-moe', '2', '--override-tensor=a_b=CPU'],
  });
});

test('launchedArgs puts the variables before the arguments, those of the command over the inherited ones', () => {
  const inherited = { LLAMA_ARG_TENSOR_SPLIT: '1,1', LLAMA_ARG_CTX_SIZE: '4096' };
  const env = { LLAMA_ARG_TENSOR_SPLIT: '3,1' };
  expect(launchedArgs({ argv: ['llama-server', '--ctx_size', '8192'], env, inherited })).toStrictEqual([
    '-ts',
    '3,1',
    '-c',
    '4096',
    '--ctx-size',
    '8192',
  ]);
});

describe('argsOfEnvironment', () => {
  test('gives the flags of the variables that place a model, and nothing of the others', () => {
    const env = {
      LLAMA_API_KEY: 'secret',
      LLAMA_ARG_PORT: '8081',
      LLAMA_ARG_CPU_MOE: '1',
      LLAMA_ARG_CTX_SIZE: '4096',
      LLAMA_ARG_OVERRIDE_TENSOR: 'blk\\.1\\.=CPU',
      LLAMA_ARG_TENSOR_SPLIT: '3,1',
      LLAMA_ARG_SWA_FULL: '1',
    };
    const args = ['-ot', 'blk\\.1\\.=CPU', '-ts', '3,1', '-c', '4096', '-cmoe', '--swa-full'];
    expect(argsOfEnvironment(env)).toStrictEqual(args);
    expect(argsOfEnvironment({})).toStrictEqual([]);
  });

  test('reads a switch as llama.cpp does, its negated variable first', () => {
    expect(argsOfEnvironment({ LLAMA_ARG_CPU_MOE: '0' })).toStrictEqual([]);
    expect(argsOfEnvironment({ LLAMA_ARG_KV_OFFLOAD: 'true' })).toStrictEqual(['-kvo']);
    expect(argsOfEnvironment({ LLAMA_ARG_KV_OFFLOAD: 'off' })).toStrictEqual(['-nkvo']);
    expect(argsOfEnvironment({ LLAMA_ARG_KV_OFFLOAD: '1', LLAMA_ARG_NO_KV_OFFLOAD: '' })).toStrictEqual(['-nkvo']);
  });
});
