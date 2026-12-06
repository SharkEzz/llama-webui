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
  create<QualityState>()((set, get) => ({
    loaded: false,
    benchmarks: [],
    runs: [],
    live: null,

    async load() {
      try {
        const [benchmarks, { runs, live }] = await Promise.all([
          call((api) => api.quality.benchmarks()),
          call((api) => api.quality.runs()),
        ]);
        set({ benchmarks, runs, live, loaded: true });
      } catch (e) {
        fail(e);
      }
    },

    receive(m) {
      switch (m.type) {
        case 'quality-progress':
          set({ live: m.payload });
          return;
        case 'quality-run': {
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
          set({ runs: get().runs.filter((r) => r.id !== m.payload.id) });
      }
    },

    async start(request) {
      try {
        const run = await call((api) => api.quality.start({ payload: request }));
        set({ runs: upsert(get().runs, run) });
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
        const run = await call((api) => api.quality.resume({ params: { id } }));
        set({ runs: upsert(get().runs, run) });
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
  }));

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

/** Whether Resume applies: a run stopped before its end, or one that ended with failed requests to ask again. */
export const resumable = (run: QualityRun): boolean =>
  run.status === 'interrupted' || run.status === 'cancelled' || (run.status === 'done' && run.counts.error > 0);

export const STATUS_LABEL: Record<QualityRunStatus, string> = {
  preparing: 'Preparing',
  running: 'Running',
  done: 'Done',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  failed: 'Failed',
};
