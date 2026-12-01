import { Array as Arr, Record as Rec, Result, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { ALLOWED_FLAGS, ALLOWED_ENV, refusedNames, refusedValues } from './allowlist.ts';
import { compile } from './checker.ts';
import { resolveEmits } from './resolve.ts';
import { CONTEXT } from './testing/context.ts';
import { SYNTAX } from './testing/sources.ts';

const names = (body: string) => Arr.map(refusedNames(compile(`preset "x"\n${body}`).emits), (r) => r.message);
const values = (body: string) =>
  Arr.map(
    resolveEmits({ preset: compile(`preset "x"\n${body}`), context: CONTEXT }).pipe(Result.getOrThrow, refusedValues),
    (r) => r.message,
  );

describe('allowlist', () => {
  it('an imported preset sets only the flags and the variables of the list (#176)', () => {
    assert.deepStrictEqual(names('flag "--jinja"\nflag "-np" = 2\nenv "GGML_CUDA_P2P" = 1\npin sm = tensor'), []);
    assert.deepStrictEqual(
      names('flag "--alias" = "x"\nflag "--chat-template" = "x"\nenv "LD_PRELOAD" = "x"\nenv "LLAMA_ARG_ALIAS" = "x"'),
      [
        '--alias is not a flag an imported preset can set',
        '--chat-template is not a flag an imported preset can set',
        'LD_PRELOAD is not a variable an imported preset can set',
        'LLAMA_ARG_ALIAS: an imported preset cannot set a LLAMA_ARG_ variable (each one is a llama-server flag)',
      ],
    );
  });

  it('the shared preset of the guide passes the allow-list (#176)', () => {
    const preset = compile(SYNTAX['guide-share'] ?? '');
    assert.isTrue(preset.ok);
    assert.deepStrictEqual(refusedNames(preset.emits), []);
    assert.deepStrictEqual(resolveEmits({ preset, context: CONTEXT }).pipe(Result.getOrThrow, refusedValues), []);
  });

  it('a refusal names its kind and its name (#176)', () => {
    assert.deepStrictEqual(refusedNames(compile('preset "x"\nenv "LD_PRELOAD" = "x"').emits), [
      { kind: 'env', name: 'LD_PRELOAD', message: 'LD_PRELOAD is not a variable an imported preset can set' },
    ]);
  });

  it.each([
    [
      'flag "--threads-batch" = cpu.logicalThreads * 1000',
      '--threads-batch: expected an integer from 1 to 1024, got “12000”',
    ],
    ['flag "--threads-batch" = 2.5', '--threads-batch: expected an integer from 1 to 1024, got “2.5”'],
    ['flag "--numa" = "numactl now"', '--numa: expected distribute, isolate or numactl, got “numactl now”'],
    ['flag "--draft-p-min" = 1.5', '--draft-p-min: expected a number from 0 to 1, got “1.5”'],
    ['flag "--jinja" = 1', '--jinja takes no value'],
    ['flag "--numa"', '--numa needs a value'],
    ['env "GGML_CUDA_P2P" = 2', 'GGML_CUDA_P2P: expected an integer from 0 to 1, got “2”'],
  ])('%s is refused when it is evaluated (#176)', (body, message) => assert.deepStrictEqual(values(body), [message]));

  it('a value inside its rule passes (#176)', () => {
    assert.deepStrictEqual(
      values('flag "--threads-batch" = cpu.logicalThreads\nflag "--numa" = "distribute"\nflag "-np" = -1'),
      [],
    );
  });

  it('a value is checked under every name of its flag, and a flag outside the list is left to refusedNames (#176)', () => {
    assert.deepStrictEqual(values('flag "-tb" = 5000\nflag "--alias" = "x"'), [
      '-tb: expected an integer from 1 to 1024, got “5000”',
    ]);
  });

  it('no name of the list is one a preset cannot write, and none is listed twice (#176)', () => {
    const all = Arr.flatMap(ALLOWED_FLAGS, (f) => f.names);
    assert.strictEqual(new Set(all).size, all.length);
    for (const name of all) assert.deepStrictEqual(compile(`preset "x"\nflag "${name}"`).diagnostics, [], name);
    for (const name of Rec.keys(ALLOWED_ENV)) assert.isFalse(Str.startsWith('LLAMA_ARG_')(name), name);
  });
});
