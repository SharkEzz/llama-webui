import { defer, type ModelCommits, type ModelEntry, type ModelUpdate, type ModelUpdates } from '@llama-webui/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { errorMessage, call as webCall } from './api';
import { debugStore } from './debug/stores';

interface ModelUpdatesState {
  /** What the server last said; null before its first reply. */
  updates: ModelUpdates | null;
  /** A check asked for by `check` is in progress. */
  checking: boolean;
  /**
   * Reads the state of the models, when the page opens and after a download. The server reads Hugging Face itself when
   * its last look is old. A failure says nothing: the list of models works without it.
   */
  load: () => Promise<void>;
  /** Has every repository read again now, those only a folder names too; a failure is shown. */
  check: () => Promise<void>;
  /** Computes the sha256 of the model at `path` and compares it again; a failure is shown. */
  verify: (path: string) => Promise<void>;
  /** The commits of the model's repository since it was downloaded. Rejects with the endpoint's tagged error. */
  commits: (path: string, signal?: AbortSignal) => Promise<ModelCommits>;
}

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface ModelUpdatesCalls {
  readonly call: typeof webCall;
}

/** `updates` with `update` in place of the one of the same model. */
const replaced = (updates: ModelUpdates | null, update: ModelUpdate): ModelUpdates | null =>
  updates && { ...updates, models: updates.models.map((m) => (m.path === update.path ? update : m)) };

/** The store of the models' updates, making its calls through `calls`. */
export const makeModelUpdatesStore = ({ call }: ModelUpdatesCalls) => {
  /** The number of the last request sent: an older one that ends after it does not undo what it said. */
  let last = 0;
  return create<ModelUpdatesState>((set, get) => ({
    updates: null,
    checking: false,
    async load() {
      const mine = ++last;
      try {
        const updates = await call((api) => api.models.updates());
        if (mine === last) set({ updates });
      } catch {
        // The models are listed without their updates.
      }
    },
    async check() {
      if (get().checking) return;
      set({ checking: true });
      using _checking = defer(() => set({ checking: false }));
      const mine = ++last;
      try {
        const updates = await call((api) => api.models.checkUpdates());
        if (mine === last) set({ updates });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    async verify(path) {
      try {
        const update = await call((api) => api.models.verify({ payload: { path } }));
        set({ updates: replaced(get().updates, update) });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    commits: (path, signal) => call((api) => api.models.commits({ query: { path } }), { signal }),
  }));
};

export const useModelUpdates = makeModelUpdatesStore({ call: webCall });

/** The paths of the listed models another version is on Hugging Face of. */
export function outdatedPaths(models: ReadonlyArray<ModelEntry>, updates: ModelUpdates | null): ReadonlySet<string> {
  const listed = new Set(models.map((m) => m.path));
  return new Set(
    (updates?.models ?? []).filter((u) => u.status === 'outdated' && listed.has(u.path)).map((u) => u.path),
  );
}

debugStore('modelUpdates', useModelUpdates);
