import type { QualityBenchmarkEntry, QualityRun } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import { compareHref, EMPTY_ADVANCED, estimateText, requestOf, startBlocker } from './form';
import { formatHalfWidth, formatPoints, formatScore, outcomeTally } from './format';

const MMLU: QualityBenchmarkEntry = {
  id: 'mmlu-pro',
  label: 'MMLU-Pro',
  sizes: [200, 500, 1000, 12_032],
  defaultSize: 200,
  gated: false,
  dataset: 'cached',
};
const GPQA: QualityBenchmarkEntry = {
  id: 'gpqa-diamond',
  label: 'GPQA Diamond',
  sizes: [50, 100, 198],
  defaultSize: 100,
  gated: true,
  dataset: 'token-required',
};

describe('format', () => {
  it('a score in percent with one decimal, a dash without one', () => {
    expect(formatScore(0.74)).toBe('74.0%');
    expect(formatScore(1)).toBe('100.0%');
    expect(formatScore(null)).toBe('—');
  });

  it('the half-width of an interval in points', () => {
    expect(formatHalfWidth(0.702, 0.778)).toBe('±3.8');
    expect(formatHalfWidth(null, 0.5)).toBe('');
  });

  it('a difference in signed points', () => {
    expect(formatPoints(0.052)).toBe('+5.2 pts');
    expect(formatPoints(-0.071)).toBe('−7.1 pts');
    expect(formatPoints(0)).toBe('0.0 pts');
  });
});

describe('outcomeTally', () => {
  it('splits the wrong answers so the outcomes add up to the items done', () => {
    const tally = outcomeTally({ done: 200, correct: 150, unparsed: 8, truncated: 2, error: 3 });
    expect(tally).toEqual({ correct: 150, wrong: 37, unparsed: 8, truncated: 2, error: 3 });
    expect(tally.correct + tally.wrong + tally.unparsed + tally.truncated + tally.error).toBe(200);
  });
});

describe('requestOf', () => {
  it('omits what is left empty', () => {
    expect(requestOf({ benchmark: 'mmlu-pro', size: 500, samples: 1, advanced: EMPTY_ADVANCED })).toEqual({
      request: { benchmark: 'mmlu-pro', size: 500, samples: 1 },
    });
  });

  it('sends the advanced settings that are set', () => {
    const advanced = { concurrency: '4', maxTokens: '8192', temperature: '0.6', seed: '42' };
    expect(requestOf({ benchmark: 'mmlu-pro', size: 200, samples: 4, advanced })).toEqual({
      request: {
        benchmark: 'mmlu-pro',
        size: 200,
        samples: 4,
        concurrency: 4,
        sampling: { maxTokens: 8192, temperature: 0.6, seed: 42 },
      },
    });
  });

  it('refuses a setting out of its range, on its field', () => {
    const at = (advanced: Partial<typeof EMPTY_ADVANCED>) =>
      requestOf({ benchmark: 'mmlu-pro', size: 200, samples: 1, advanced: { ...EMPTY_ADVANCED, ...advanced } });
    expect(at({ concurrency: '0' })).toEqual({ field: 'concurrency', error: 'Between 1 and 64' });
    expect(at({ concurrency: '2.5' })).toEqual({ field: 'concurrency', error: 'Between 1 and 64' });
    expect(at({ maxTokens: 'x' })).toEqual({ field: 'maxTokens', error: 'A whole number, at least 1' });
    expect(at({ temperature: '3' })).toEqual({ field: 'temperature', error: 'Between 0 and 2' });
    expect(at({ seed: '1.5' })).toEqual({ field: 'seed', error: 'A whole number' });
  });
});

describe('startBlocker', () => {
  const ok = { serving: true, external: false, entry: MMLU, qualityRunning: false, benchRunning: false };

  it('none when a server serves and nothing runs', () => {
    expect(startBlocker(ok)).toBeNull();
  });

  it('says why Start is off, the server first', () => {
    expect(startBlocker({ ...ok, serving: false })).toBe('Start a server to run a benchmark.');
    expect(startBlocker({ ...ok, external: true, qualityRunning: true })).toBe(
      'An external server cannot be measured: stop it, then start a profile.',
    );
    expect(startBlocker({ ...ok, qualityRunning: true })).toBe('A quality run is in progress.');
    expect(startBlocker({ ...ok, benchRunning: true })).toBe('A speed benchmark is running.');
    expect(startBlocker({ ...ok, entry: GPQA })).toBe('GPQA Diamond needs a Hugging Face token.');
  });
});

describe('estimateText', () => {
  it('requests and the duration, or why there is none', () => {
    expect(estimateText({ requests: 200, tokensPerAnswer: 900, tokensPerSecond: 210, seconds: 857 })).toBe(
      '200 requests · about 14 min',
    );
    expect(estimateText({ requests: 1, tokensPerAnswer: 900, tokensPerSecond: null, seconds: null })).toBe(
      '1 request · no estimate yet (run a benchmark once)',
    );
    expect(estimateText({ requests: 12_032, tokensPerAnswer: 900, tokensPerSecond: 210, seconds: 40 })).toBe(
      '12,032 requests · under a minute',
    );
    expect(estimateText({ requests: 800, tokensPerAnswer: 900, tokensPerSecond: 50, seconds: 4 * 3600 + 600 })).toBe(
      '800 requests · about 4 h 10 min',
    );
  });
});

describe('compareHref', () => {
  it('A is the older run', () => {
    const run = (id: number, createdAt: number) => ({ id, createdAt }) as Pick<QualityRun, 'id' | 'createdAt'>;
    expect(compareHref([run(9, 200), run(4, 100)])).toBe('/quality/compare?a=4&b=9');
    expect(compareHref([run(3, 100), run(7, 300)])).toBe('/quality/compare?a=3&b=7');
  });
});
