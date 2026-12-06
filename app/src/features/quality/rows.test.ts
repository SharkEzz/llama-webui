import { compareRuns, type QualityItemStatus, type QualityOutcome, type QualityRun } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import {
  axisPct,
  canCompare,
  chipCounts,
  compareCounts,
  compareRows,
  correctText,
  filterCompare,
  filterRows,
  questionRows,
} from './rows';

const outcome = (
  questionId: string,
  status: QualityItemStatus,
  sample = 0,
  category: string | null = 'physics',
): QualityOutcome => ({
  questionId,
  sample,
  status,
  extracted: status === 'correct' ? 'A' : 'B',
  expected: 'A',
  tokens: 10,
  durationMs: 100,
  category,
});

describe('questionRows', () => {
  it('groups samples by question and scores them', () => {
    const rows = questionRows([outcome('q1', 'correct'), outcome('q1', 'wrong', 1), outcome('q2', 'correct')]);
    expect(rows.map((r) => [r.questionId, r.score, r.correct, r.samples.length])).toEqual([
      ['q1', 0.5, 1, 2],
      ['q2', 1, 1, 1],
    ]);
  });

  it('a question with an error sample', () => {
    const [row] = questionRows([outcome('q1', 'correct'), outcome('q1', 'error', 1)]);
    expect(row?.score).toBe(1);
    expect(row?.outcomes.has('error')).toBe(true);
    const [failed] = questionRows([outcome('q2', 'error')]);
    expect(failed?.score).toBeNull();
  });

  it('each chip counts its own outcome: wrong is a wrong letter only', () => {
    const rows = questionRows([
      outcome('q1', 'unparsed'),
      outcome('q2', 'truncated'),
      outcome('q3', 'correct'),
      outcome('q4', 'wrong'),
    ]);
    expect(chipCounts(rows)).toEqual({ all: 4, correct: 1, wrong: 1, unparsed: 1, truncated: 1, error: 0 });
  });

  it('filters by outcome and subject', () => {
    const rows = questionRows([
      outcome('q1', 'wrong', 0, 'law'),
      outcome('q2', 'wrong', 0, 'physics'),
      outcome('q3', 'correct', 0, 'law'),
    ]);
    expect(filterRows(rows, { outcome: 'wrong', category: null }).map((r) => r.questionId)).toEqual(['q1', 'q2']);
    expect(filterRows(rows, { outcome: 'all', category: 'law' }).map((r) => r.questionId)).toEqual(['q1', 'q3']);
    expect(filterRows(rows, { outcome: 'wrong', category: 'law' }).map((r) => r.questionId)).toEqual(['q1']);
  });
});

describe('compareRows', () => {
  it('compare: differ, A better, B better, both wrong', () => {
    const a = questionRows([
      outcome('q1', 'correct'),
      outcome('q2', 'wrong'),
      outcome('q3', 'wrong'),
      outcome('q4', 'correct'),
      outcome('q5', 'correct'),
      outcome('q5', 'wrong', 1),
    ]);
    const b = questionRows([
      outcome('q1', 'wrong'),
      outcome('q2', 'correct'),
      outcome('q3', 'unparsed'),
      outcome('q4', 'correct'),
      outcome('q5', 'correct'),
      outcome('q5', 'correct', 1),
    ]);
    const rows = compareRows(a, b);
    expect(compareCounts(rows)).toEqual({ differ: 3, 'a-better': 1, 'b-better': 2, 'both-wrong': 1 });
    expect(filterCompare(rows, 'a-better').map((r) => r.questionId)).toEqual(['q1']);
    expect(filterCompare(rows, 'b-better').map((r) => r.questionId)).toEqual(['q2', 'q5']);
    expect(filterCompare(rows, 'both-wrong').map((r) => r.questionId)).toEqual(['q3']);
    expect(filterCompare(rows, 'differ').map((r) => r.questionId)).toEqual(['q1', 'q2', 'q5']);
  });

  it('a question all in error is not common', () => {
    const itemsA = [outcome('q1', 'correct'), outcome('q2', 'error'), outcome('q3', 'wrong')];
    const itemsB = [outcome('q1', 'wrong'), outcome('q2', 'correct'), outcome('q4', 'correct')];
    const rows = compareRows(questionRows(itemsA), questionRows(itemsB));
    expect(rows.map((r) => r.questionId)).toEqual(['q1']);
    expect(rows).toHaveLength(compareRuns(itemsA, itemsB).common);
  });
});

describe('axisPct', () => {
  it('axisPct clamps', () => {
    expect(axisPct(0.5, 0, 1)).toBe(50);
    expect(axisPct(-1, 0, 1)).toBe(0);
    expect(axisPct(2, 0, 1)).toBe(100);
    expect(axisPct(0, -0.1, 0.1)).toBe(50);
  });
});

describe('canCompare', () => {
  const run = (id: number, benchmark: QualityRun['benchmark'], promptVersion = 1) =>
    ({ id, benchmark, promptVersion }) as Pick<QualityRun, 'id' | 'benchmark' | 'promptVersion'>;

  it('canCompare refuses one run, three runs, two benchmarks, two prompt versions', () => {
    expect(canCompare([run(1, 'mmlu-pro')])).toEqual({ ok: false, reason: 'Pick two runs' });
    expect(canCompare([run(1, 'mmlu-pro'), run(2, 'mmlu-pro'), run(3, 'mmlu-pro')])).toEqual({
      ok: false,
      reason: 'Pick two runs',
    });
    expect(canCompare([run(1, 'mmlu-pro'), run(2, 'gpqa-diamond')])).toEqual({
      ok: false,
      reason: 'Pick two runs of the same benchmark',
    });
    expect(canCompare([run(1, 'mmlu-pro'), run(2, 'mmlu-pro', 2)])).toEqual({
      ok: false,
      reason: 'These runs were asked with different prompt versions',
    });
    expect(canCompare([run(1, 'mmlu-pro'), run(2, 'mmlu-pro')])).toEqual({ ok: true });
  });
});

describe('correctText', () => {
  it('counts right samples over scored ones: a failed request is neither right nor wrong', () => {
    const [withError, withWrong, allErrors] = questionRows([
      outcome('q1', 'correct', 0),
      outcome('q1', 'error', 1),
      outcome('q2', 'correct', 0),
      outcome('q2', 'wrong', 1),
      outcome('q3', 'error', 0),
      outcome('q3', 'error', 1),
    ]);
    expect([withError, withWrong, allErrors].map((row) => row && correctText(row))).toEqual(['1/1', '1/2', '—']);
  });
});
