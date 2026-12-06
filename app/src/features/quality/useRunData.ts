import type { QualityOutcome, QualityQuestionView, QualityRun } from '@llama-webui/shared';
import { useEffect, useRef, useState } from 'react';
import { call, errorMessage } from '@/lib/api';
import { useQuality, withLive } from '@/lib/quality';

/** A running run's outcomes are read again at most this often, as its live progress comes. */
export const OUTCOMES_REFRESH_MS = 10_000;

export interface RunData {
  /** The store's copy when it has one (kept up to date by `/ws`), with the live counts of a run in progress. */
  readonly run: QualityRun | null;
  readonly outcomes: ReadonlyArray<QualityOutcome> | null;
  /** Why the outcomes could not be read (the run itself may still show). */
  readonly outcomesError: string | null;
  /** Why the run cannot be shown (`Quality run not found`). */
  readonly error: string | null;
}

/** A run and its outcomes: read once, then again as a running run progresses and once more when it ends. */
export function useRunData(id: number): RunData {
  const stored = useQuality((s) => s.runs.find((r) => r.id === id) ?? null);
  const live = useQuality((s) => (s.live?.runId === id ? s.live : null));
  const [fetched, setFetched] = useState<{ id: number; run: QualityRun | null; error: string | null } | null>(null);
  const [outcomes, setOutcomes] = useState<{
    id: number;
    list: ReadonlyArray<QualityOutcome> | null;
    error: string | null;
  } | null>(null);
  const [tick, setTick] = useState(0);
  const lastRead = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let current = true;
    call((api) => api.quality.get({ params: { id } })).then(
      ({ run }) => current && setFetched({ id, run, error: null }),
      (e: unknown) => current && setFetched({ id, run: null, error: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [id]);

  const status = (stored ?? fetched?.run)?.status;
  useEffect(() => {
    let current = true;
    lastRead.current = Date.now();
    call((api) => api.quality.outcomes({ params: { id } })).then(
      (reply) => current && setOutcomes({ id, list: reply.outcomes, error: null }),
      // A list read before stays shown: a later read that fails only says so.
      (e: unknown) =>
        current && setOutcomes((o) => ({ id, list: o?.id === id ? o.list : null, error: errorMessage(e) })),
    );
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- tick and status are triggers: the outcomes are read again as the run progresses, and once when its status changes
  }, [id, tick, status]);

  // A live progress of this run asks for the outcomes again, no more often than OUTCOMES_REFRESH_MS.
  const done = live?.done ?? null;
  useEffect(() => {
    if (done === null || timer.current !== null) return;
    const wait = Math.max(0, lastRead.current + OUTCOMES_REFRESH_MS - Date.now());
    timer.current = setTimeout(() => {
      timer.current = null;
      setTick((t) => t + 1);
    }, wait);
  }, [done]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const base = stored ?? (fetched?.id === id ? fetched.run : null);
  return {
    run: base === null ? null : withLive(base, live),
    outcomes: outcomes?.id === id ? outcomes.list : null,
    outcomesError: outcomes?.id === id ? outcomes.error : null,
    error: stored === null && fetched?.id === id ? fetched.error : null,
  };
}

/** One question of a run with its replies; read again when `version` (its samples' outcomes) changes. */
export function useQuestion(
  runId: number,
  questionId: string | null,
  version: string,
): { view: QualityQuestionView | null; error: string | null } {
  const [state, setState] = useState<{
    key: string;
    view: QualityQuestionView | null;
    error: string | null;
  } | null>(null);
  const key = `${runId}/${questionId ?? ''}`;
  useEffect(() => {
    if (questionId === null) return;
    let current = true;
    call((api) => api.quality.question({ params: { id: runId, questionId } })).then(
      (view) => current && setState({ key: `${runId}/${questionId}`, view, error: null }),
      (e: unknown) => current && setState({ key: `${runId}/${questionId}`, view: null, error: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- version is a trigger: a sample answered while the run goes on is read again
  }, [runId, questionId, version]);
  return state?.key === key ? { view: state.view, error: state.error } : { view: null, error: null };
}
