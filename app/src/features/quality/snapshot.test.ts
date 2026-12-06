import type { QualityRun } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import { maxTokensText, numberAt } from './snapshot';

const run = (sampling: QualityRun['sampling'], nCtx?: number) =>
  ({
    benchmark: 'mmlu-pro',
    sampling,
    server: { props: nCtx === undefined ? {} : { default_generation_settings: { n_ctx: nCtx } } },
  }) as unknown as QualityRun;

describe('maxTokensText', () => {
  it('the max tokens the run asked: sent, else the default within the slot context', () => {
    expect(maxTokensText(run({ maxTokens: 2048 }, 4096))).toBe('2,048 (sent)');
    expect(maxTokensText(run({}, 65_536))).toBe('16,384 (default)');
    expect(maxTokensText(run({}, 4096))).toBe('4,096 (slot context)');
    expect(maxTokensText(run({}))).toBe('16,384 (default)');
    // As the server reads it: a context of 0 is no context.
    expect(maxTokensText(run({}, 0))).toBe('16,384 (default)');
  });
});

describe('numberAt', () => {
  it('a finite number at a path of a /props snapshot, else undefined', () => {
    const props = { a: { b: 3, c: 'x' } };
    expect(numberAt(props, ['a', 'b'])).toBe(3);
    expect(numberAt(props, ['a', 'c'])).toBeUndefined();
    expect(numberAt(props, ['a', 'b', 'd'])).toBeUndefined();
  });
});
