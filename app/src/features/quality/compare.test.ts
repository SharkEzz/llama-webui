import type { QualityComparison } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import { comparisonVersion, differLine, verdictAxis, verdictText } from './compare';

const cmp = (patch: Partial<QualityComparison>): QualityComparison => ({
  a: 1,
  b: 2,
  common: 200,
  diff: 0,
  low: 0,
  high: 0,
  significant: false,
  samplingDiffers: false,
  datasetDiffers: false,
  ...patch,
});

describe('verdictText', () => {
  it('within the noise: no significant difference, the interval includes 0', () => {
    expect(verdictText(cmp({ diff: -0.034, low: -0.071, high: 0.003 }))).toBe(
      'No significant difference. The 95% interval (−7.1 to +0.3 pts) includes 0.',
    );
  });

  it('significant: which way and by how much, the interval excludes 0', () => {
    expect(verdictText(cmp({ diff: -0.052, low: -0.08, high: -0.024, significant: true }))).toBe(
      'B scores 5.2 pts lower. The 95% interval (−8.0 to −2.4 pts) excludes 0.',
    );
    expect(verdictText(cmp({ diff: 0.031, low: 0.012, high: 0.05, significant: true }))).toBe(
      'B scores 3.1 pts higher. The 95% interval (+1.2 to +5.0 pts) excludes 0.',
    );
  });

  it('a difference of two scores never reads past ±100 points, however few the questions', () => {
    expect(verdictText(cmp({ common: 10, diff: -0.25, low: -1.0455, high: 0.5455 }))).toBe(
      'No significant difference. The 95% interval (−100.0 to +54.6 pts) includes 0.',
    );
  });

  it('too few questions in common: no verdict, whatever the interval', () => {
    expect(verdictText(cmp({ common: 9, diff: 1, low: 0.4, high: 1 }))).toBe(
      'Only 9 scored questions in common: at least 10 are needed to tell a difference from noise.',
    );
  });

  it('nothing in common', () => {
    expect(verdictText(cmp({ common: 0, diff: null, low: null, high: null }))).toBe(
      'The two runs have no scored question in common.',
    );
    expect(verdictText(cmp({ common: 1, diff: null, low: null, high: null }))).toBe(
      'The two runs have only one scored question in common: too few to compare.',
    );
  });
});

describe('differLine', () => {
  it('how many questions differ and which way', () => {
    expect(differLine({ differ: 14, 'a-better': 9, 'b-better': 5, 'both-wrong': 20 })).toBe(
      '14 questions differ: A better on 9, B better on 5.',
    );
    expect(differLine({ differ: 1, 'a-better': 1, 'b-better': 0, 'both-wrong': 0 })).toBe(
      '1 question differs: A better on 1, B better on 0.',
    );
    expect(differLine({ differ: 1234, 'a-better': 1200, 'b-better': 34, 'both-wrong': 0 })).toBe(
      '1,234 questions differ: A better on 1,200, B better on 34.',
    );
    expect(differLine({ differ: 0, 'a-better': 0, 'b-better': 0, 'both-wrong': 3 })).toBe(
      'The two runs agree on every common question.',
    );
  });
});

describe('verdictAxis', () => {
  it('symmetric around 0, at least ±5 points', () => {
    expect(verdictAxis(cmp({ low: -0.02, high: 0.01 }))).toEqual({ min: -0.05, max: 0.05 });
    expect(verdictAxis(cmp({ low: -0.12, high: 0.03 }))).toEqual({ min: -0.12, max: 0.12 });
    expect(verdictAxis(cmp({ low: null, high: null }))).toEqual({ min: -0.05, max: 0.05 });
    expect(verdictAxis(cmp({ low: -1.0455, high: 0.5455 }))).toEqual({ min: -1, max: 1 });
  });
});

describe('comparisonVersion', () => {
  const outcomes = (n: number, status = 'correct') => Array.from({ length: n }, () => ({ status }));
  it("none until both runs' outcomes are read: the comparison is asked once, with them", () => {
    expect(comparisonVersion({ status: 'done', outcomes: null }, { status: 'done', outcomes: outcomes(3) })).toBeNull();
    expect(
      comparisonVersion({ status: undefined, outcomes: outcomes(3) }, { status: 'done', outcomes: outcomes(3) }),
    ).toBeNull();
  });

  it('moves with the outcomes as they are read again, not with each live progress', () => {
    const a = { status: 'running', outcomes: outcomes(10) };
    const b = { status: 'done', outcomes: outcomes(200) };
    const v = comparisonVersion(a, b);
    expect(comparisonVersion({ ...a }, { ...b })).toBe(v);
    expect(comparisonVersion({ ...a, outcomes: outcomes(14) }, b)).not.toBe(v);
    expect(comparisonVersion({ ...a, status: 'done' }, b)).not.toBe(v);
  });

  it('moves when a resume answers again the errors: as many outcomes, other statuses', () => {
    const b = { status: 'done', outcomes: outcomes(3) };
    const before = comparisonVersion({ status: 'running', outcomes: outcomes(3, 'error') }, b);
    expect(comparisonVersion({ status: 'running', outcomes: outcomes(3, 'wrong') }, b)).not.toBe(before);
  });
});
