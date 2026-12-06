import { Api, type QualityLive, type QualityRun } from '@llama-webui/shared';
import { describe, expect, it } from 'vitest';
import { makeCall } from './api';
import { makeQualityStore, resumable } from './quality';

const run = (id: number, patch: Partial<QualityRun> = {}): QualityRun => ({
  id,
  benchmark: 'mmlu-pro',
  size: 200,
  samples: 1,
  concurrency: 2,
  sampling: {},
  status: 'done',
  error: null,
  server: { profileId: null, profileName: null, command: null, modelPath: '/m.gguf', props: {} },
  datasetVersion: 'v1',
  promptVersion: 1,
  counts: { total: 200, done: 200, correct: 150, wrong: 50, unparsed: 0, truncated: 0, error: 0 },
  score: 0.75,
  low: 0.69,
  high: 0.8,
  tokens: 1000,
  createdAt: id,
  startedAt: id,
  finishedAt: id + 1,
  ...patch,
});

const LIVE: QualityLive = {
  runId: 3,
  done: 10,
  total: 200,
  correct: 7,
  unparsed: 1,
  truncated: 0,
  error: 0,
  score: 0.7,
  low: 0.4,
  high: 0.9,
  etaMs: 60_000,
};

/** A store whose calls never leave: `receive` makes none. */
const store = () =>
  makeQualityStore({
    call: makeCall(Api, () => Promise.reject(new Error('no network in this test'))),
  });

describe('the quality store', () => {
  it('a quality-run inserts a run, then replaces it by id, newest first', () => {
    const s = store();
    s.getState().receive({ type: 'quality-run', payload: run(1) });
    s.getState().receive({ type: 'quality-run', payload: run(2, { status: 'running' }) });
    s.getState().receive({ type: 'quality-run', payload: run(2, { status: 'done' }) });
    expect(s.getState().runs.map((r) => [r.id, r.status])).toEqual([
      [2, 'done'],
      [1, 'done'],
    ]);
  });

  it('a quality-deleted removes the run', () => {
    const s = store();
    s.getState().receive({ type: 'quality-run', payload: run(1) });
    s.getState().receive({ type: 'quality-deleted', payload: { id: 1 } });
    expect(s.getState().runs).toEqual([]);
  });

  it('a quality-progress sets the live, null clears it', () => {
    const s = store();
    s.getState().receive({ type: 'quality-progress', payload: LIVE });
    expect(s.getState().live).toEqual(LIVE);
    s.getState().receive({ type: 'quality-progress', payload: null });
    expect(s.getState().live).toBeNull();
  });
});

describe('resumable', () => {
  it('interrupted and cancelled runs, and done ones with errors', () => {
    expect(resumable(run(1, { status: 'interrupted' }))).toBe(true);
    expect(resumable(run(1, { status: 'cancelled' }))).toBe(true);
    expect(resumable(run(1))).toBe(false);
    expect(resumable(run(1, { counts: { ...run(1).counts, error: 2 } }))).toBe(true);
    expect(resumable(run(1, { status: 'failed' }))).toBe(false);
    expect(resumable(run(1, { status: 'running' }))).toBe(false);
  });
});
