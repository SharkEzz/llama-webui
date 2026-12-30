import { Api, type QualityLive, type QualityRun } from '@llama-webui/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeCall } from './api';
import { makeQualityStore, resumable, withLive } from './quality';

// The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
beforeEach(() => {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const run = (id: number, patch: Partial<QualityRun> = {}): QualityRun => ({
  id,
  benchmark: 'mmlu-pro',
  size: 200,
  samples: 1,
  concurrency: 2,
  sampling: {},
  status: 'done',
  error: null,
  server: { profileId: 1, profileName: 'A', command: 'llama-server', modelPath: '/m.gguf', props: {} },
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
  pausedMs: 0,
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

  it('a run that starts running reads the catalogue again: its dataset is now on the disk', async () => {
    const asked: string[] = [];
    const s = makeQualityStore({
      call: makeCall(Api, (input) => {
        asked.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
        return Promise.resolve(Response.json([]));
      }),
    });
    s.getState().receive({ type: 'quality-run', payload: run(1, { status: 'preparing' }) });
    s.getState().receive({ type: 'quality-run', payload: run(1, { status: 'running' }) });
    await vi.waitFor(() => expect(asked).toEqual(['/api/quality/benchmarks']));
  });
});

describe('a reply of the API after the push channel', () => {
  it('a resume reply does not undo the newer status the push channel brought', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = makeQualityStore({
      call: makeCall(Api, async () => {
        await gate;
        return Response.json(run(3, { status: 'preparing' }), { status: 202 });
      }),
    });
    s.getState().receive({ type: 'quality-run', payload: run(3, { status: 'cancelled' }) });
    const resumed = s.getState().resume(3);
    s.getState().receive({ type: 'quality-run', payload: run(3, { status: 'running' }) });
    release();
    await resumed;
    expect(s.getState().runs.map((r) => r.status)).toEqual(['running']);
  });
});

describe('a load after the push channel', () => {
  it('keeps what the push channel brought during the load: a run that ended stays ended, its live gone', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = makeQualityStore({
      call: makeCall(Api, async (input) => {
        await gate;
        return new URL(input instanceof Request ? input.url : String(input)).pathname === '/api/quality/benchmarks'
          ? Response.json([])
          : Response.json({ runs: [run(3, { status: 'running' }), run(2)], live: LIVE });
      }),
    });
    const loading = s.getState().load();
    s.getState().receive({ type: 'quality-run', payload: run(3, { status: 'done' }) });
    s.getState().receive({ type: 'quality-progress', payload: null });
    s.getState().receive({ type: 'quality-deleted', payload: { id: 2 } });
    release();
    await loading;
    expect(s.getState().runs.map((r) => [r.id, r.status])).toEqual([[3, 'done']]);
    expect(s.getState().live).toBeNull();
    expect(s.getState().loaded).toBe(true);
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

  it('no run without a profile: deleted since, or asked of an external server', () => {
    const server = { ...run(1).server, profileId: null };
    expect(resumable(run(1, { status: 'interrupted', server }))).toBe(false);
  });
});

describe('withLive', () => {
  it('the run in progress reads its score and counts from the live state', () => {
    const running = withLive(run(3, { status: 'running', score: null }), LIVE);
    expect([running.score, running.counts.done, running.counts.wrong, running.counts.unparsed]).toEqual([
      0.7, 10, 3, 1,
    ]);
  });

  it('another run, or no live state, is left as it is', () => {
    expect(withLive(run(1), LIVE)).toEqual(run(1));
    expect(withLive(run(3), null)).toEqual(run(3));
  });
});
