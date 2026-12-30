import type { LlamaBuildStatus } from '@llama-webui/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { errorMessage, call as webCall } from './api';

interface LlamaBuildState {
  /** What the server last said; null before its first reply. */
  status: LlamaBuildStatus | null;
  /** What this page waits for. */
  working: 'clone' | 'check' | null;
  /** Rereads the status, without a request to GitHub. A failure keeps the last one. */
  load: () => Promise<void>;
  /**
   * When the Settings page opens: the status, then a check the server makes only when its last one is old and the
   * setting is on. A clone another page asked for is waited for. A failure says nothing: the rest of the page works.
   */
  open: () => Promise<void>;
  /** Clones llama.cpp; a failure is shown. */
  clone: () => Promise<void>;
  /** Asks GitHub now; a failure is in the status. */
  check: () => Promise<void>;
}

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface LlamaBuildCalls {
  readonly call: typeof webCall;
}

/** The store of the llama.cpp clone, making its calls through `calls`. */
export const makeLlamaBuildStore = ({ call }: LlamaBuildCalls) => {
  /** Counts the reads sent and the changes made: a read that ends after a newer one of either says nothing new. */
  let last = 0;
  return create<LlamaBuildState>((set, get) => {
    const read = async () => {
      const mine = ++last;
      const status = await call((api) => api.llamaBuild.status());
      if (mine === last) set({ status });
      return status;
    };
    /** A clone or a check: its reply is always kept, and the reads sent before it came are not. */
    const change = async (request: () => Promise<LlamaBuildStatus>) => {
      const status = await request();
      last++;
      set({ status });
    };
    /** `request` as the page's one piece of work; a second one asked for meanwhile is not sent. */
    const work = async (working: 'clone' | 'check', request: () => Promise<LlamaBuildStatus>) => {
      if (get().working !== null) return;
      set({ working });
      try {
        await change(request);
      } catch (e) {
        toast.error(errorMessage(e));
      } finally {
        set({ working: null });
      }
    };
    const clone = () => work('clone', () => call((api) => api.llamaBuild.clone()));

    return {
      status: null,
      working: null,
      async load() {
        await read().catch(() => {});
      },
      async open() {
        try {
          const { busy, cloned } = await read();
          if (busy === 'clone') await clone();
          else if (cloned) await change(() => call((api) => api.llamaBuild.check({ payload: { force: false } })));
        } catch {
          // The settings are edited without it.
        }
      },
      clone,
      check: () => work('check', () => call((api) => api.llamaBuild.check({ payload: { force: true } }))),
    };
  });
};

export const useLlamaBuild = makeLlamaBuildStore({ call: webCall });
