import { describe, expect, it } from 'vitest';
import { mmluProRuns } from './shots.ts';

describe('mmluProRuns', () => {
  const runs = [
    { id: 5, benchmark: 'gpqa-diamond', status: 'done' },
    { id: 4, benchmark: 'mmlu-pro', status: 'running' },
    { id: 3, benchmark: 'mmlu-pro', status: 'done' },
    { id: 2, benchmark: 'gpqa-diamond', status: 'done' },
    { id: 1, benchmark: 'mmlu-pro', status: 'done' },
  ];

  it('the finished MMLU-Pro runs, newest first: a GPQA run is never captured, its questions stay private', () => {
    expect(mmluProRuns(runs, 2)).toEqual([3, 1]);
    expect(mmluProRuns(runs, 1)).toEqual([3]);
  });

  it('refuses when there are not enough: the shot fails rather than capture another run', () => {
    expect(() => mmluProRuns(runs, 3)).toThrow('demo-seed quality');
  });
});
