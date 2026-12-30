import type {
  QualityBenchmarkEntry,
  QualityLive,
  QualityRun,
  QualityRunRequest,
  QualityRunStatus,
  WsMessage,
} from '@llama-webui/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { errorMessage, call as webCall } from './api';
import { onWs, useWs } from './ws';

/** The messages of the quality runs on the push channel. */
type QualityMessage = Extract<WsMessage, { type: 'quality-run' | 'quality-progress' | 'quality-deleted' }>;

interface QualityState {
  loaded: boolean;
  benchmarks: ReadonlyArray<QualityBenchmarkEntry>;
  /** Newest first. */
  runs: ReadonlyArray<QualityRun>;
  live: QualityLive | null;
  load: () => Promise<void>;
  /** A message of the runs (`quality-run`, `quality-progress`, `quality-deleted`). */
  receive: (m: QualityMessage) => void;
  /** The run started (`preparing`), or null when it was refused (the reason shown). */
  start: (request: QualityRunRequest) => Promise<QualityRun | null>;
  cancel: (id: number) => Promise<void>;
  resume: (id: number) => Promise<QualityRun | null>;
  /** Whether it was deleted. */
  remove: (id: number) => Promise<boolean>;
}

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface QualityCalls {
  readonly call: typeof webCall;
}

const fail = (e: unknown) => void toast.error(errorMessage(e));

/** `run` in `runs`, replacing the one of its id, the newest first. */
const upsert = (runs: ReadonlyArray<QualityRun>, run: QualityRun): ReadonlyArray<QualityRun> =>
  runs.some((r) => r.id === run.id)
    ? runs.map((r) => (r.id === run.id ? run : r))
    : [run, ...runs].toSorted((x, y) => y.createdAt - x.createdAt || y.id - x.id);

export const makeQualityStore = ({ call }: QualityCalls) =>
  create<QualityState>()((set, get) => {
    // How many pushed versions of each run arrived: a reply of the API is older than any that arrived during its call.
    const pushed = new Map<number, number>();
    const pushes = (id: number) => pushed.get(id) ?? 0;
    /** The run a start or a resume replied, unless the push channel brought a newer one during the call. */
    const replied = (run: QualityRun, before: number) => {
      if (pushes(run.id) === before) set({ runs: upsert(get().runs, run) });
    };
    /** What the push channel changed during each load in flight: the runs it named, and whether it moved the live. */
    const loads = new Set<{ ids: Set<number>; live: boolean }>();
    return {
      loaded: false,
      benchmarks: [],
      runs: [],
      live: null,

      async load() {
        try {
          const seen = { ids: new Set<number>(), live: false };
          loads.add(seen);
          try {
            const [benchmarks, reply] = await Promise.all([
              call((api) => api.quality.benchmarks()),
              call((api) => api.quality.runs()),
            ]);
            // What the push channel brought during the call is newer than the reply: it is kept.
            const now = get();
            let runs: ReadonlyArray<QualityRun> = reply.runs.filter((r) => !seen.ids.has(r.id));
            for (const r of now.runs) if (seen.ids.has(r.id)) runs = upsert(runs, r);
            set({ benchmarks, runs, live: seen.live ? now.live : reply.live, loaded: true });
          } finally {
            loads.delete(seen);
          }
        } catch (e) {
          fail(e);
        }
      },

      receive(m) {
        switch (m.type) {
          case 'quality-progress':
            for (const seen of loads) seen.live = true;
            set({ live: m.payload });
            return;
          case 'quality-run': {
            pushed.set(m.payload.id, pushes(m.payload.id) + 1);
            for (const seen of loads) seen.ids.add(m.payload.id);
            const before = get().runs.find((r) => r.id === m.payload.id);
            set({ runs: upsert(get().runs, m.payload) });
            // A run past `preparing` has its dataset on the disk: the catalogue's state of it changed.
            if (before?.status === 'preparing' && m.payload.status !== 'preparing') {
              call((api) => api.quality.benchmarks()).then(
                (benchmarks) => set({ benchmarks }),
                () => undefined,
              );
            }
            return;
          }
          case 'quality-deleted':
            for (const seen of loads) seen.ids.add(m.payload.id);
            set({ runs: get().runs.filter((r) => r.id !== m.payload.id) });
        }
      },

      async start(request) {
        try {
          const run = await call((api) => api.quality.start({ payload: request }));
          // A new run: any version of it pushed already is newer than this reply.
          replied(run, 0);
          return run;
        } catch (e) {
          fail(e);
          return null;
        }
      },

      async cancel(id) {
        try {
          await call((api) => api.quality.cancel({ params: { id } }));
        } catch (e) {
          fail(e);
        }
      },

      async resume(id) {
        try {
          const before = pushes(id);
          const run = await call((api) => api.quality.resume({ params: { id } }));
          replied(run, before);
          return run;
        } catch (e) {
          fail(e);
          return null;
        }
      },

      async remove(id) {
        try {
          await call((api) => api.quality.remove({ params: { id } }));
          set({ runs: get().runs.filter((r) => r.id !== id) });
          return true;
        } catch (e) {
          fail(e);
          return false;
        }
      },
    };
  });

export const useQuality = makeQualityStore({ call: webCall });

let started = false;
/** The `/ws` subscription (once): runs created, changed or deleted, the live progress; a reload on every (re)connect. */
export function startQualitySync(): void {
  if (started) return;
  started = true;
  const receive = (m: QualityMessage) => useQuality.getState().receive(m);
  onWs('quality-progress', receive);
  onWs('quality-run', receive);
  onWs('quality-deleted', receive);
  useWs.subscribe((s, prev) => {
    if (s.status === 'open' && prev.status !== 'open') void useQuality.getState().load();
  });
}

/**
 * A run with what its live progress counts so far: the run in progress is republished only when its status changes,
 * so a page reads its score and outcomes from the live state meanwhile.
 */
export const withLive = (run: QualityRun, live: QualityLive | null): QualityRun =>
  live === null || live.runId !== run.id
    ? run
    : {
        ...run,
        score: live.score,
        low: live.low,
        high: live.high,
        counts: {
          total: live.total,
          done: live.done,
          correct: live.correct,
          // As the server counts it: every stored answer neither right nor failed, unparsed and truncated included.
          wrong: live.done - live.correct - live.error,
          unparsed: live.unparsed,
          truncated: live.truncated,
          error: live.error,
        },
      };

/**
 * Whether Resume applies: a run stopped before its end, or one that ended with failed requests to ask again. Never
 * without a profile (it was deleted, or the run measured an external server): nothing can run its configuration again.
 */
export const resumable = (run: QualityRun): boolean =>
  run.server.profileId !== null &&
  (run.status === 'interrupted' || run.status === 'cancelled' || (run.status === 'done' && run.counts.error > 0));

export const STATUS_LABEL: Record<QualityRunStatus, string> = {
  preparing: 'Preparing',
  running: 'Running',
  done: 'Done',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  failed: 'Failed',
};
