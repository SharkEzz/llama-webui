import {
  LLAMA_BUILD_LINES,
  type LlamaBuild,
  type LlamaBuildLine,
  type LlamaBuildRequest,
  type LlamaBuildRun,
  type WsMessage,
} from '@llama-webui/shared';
import { toast } from 'sonner';
import { create } from 'zustand';
import { errorMessage, call as webCall } from './api';
import { useLlamaBuild } from './llamaBuild';
import { isRunning, restartServer, useServer } from './server';
import { useSettings } from './settings';
import { onWs, useWs } from './ws';

type CompileMessage = Extract<WsMessage, { type: 'llama-build-run' | 'llama-build-log' }>;

interface LlamaCompileState {
  /** The build in progress, or the last one since llama-webui started. */
  run: LlamaBuildRun | null;
  /** Its output, the last lines of it. */
  lines: ReadonlyArray<LlamaBuildLine>;
  /** The builds made, newest first; null before the server's first reply. */
  builds: ReadonlyArray<LlamaBuild> | null;
  /** What this page waits for. */
  working: 'start' | 'cancel' | null;
  load: () => Promise<void>;
  receive: (m: CompileMessage) => void;
  /** Starts a build; a refusal is shown. */
  start: (request: LlamaBuildRequest) => Promise<void>;
  cancel: () => Promise<void>;
  /** Sets the `binary` setting to a build, and offers to restart a llama-server that runs. */
  use: (build: Pick<LlamaBuild, 'id' | 'version'>) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface LlamaCompileCalls {
  readonly call: typeof webCall;
}

const fail = (e: unknown) => void toast.error(errorMessage(e));

/** The lines of both, once each and in order, the last ones kept. */
const merge = (
  held: ReadonlyArray<LlamaBuildLine>,
  incoming: ReadonlyArray<LlamaBuildLine>,
): ReadonlyArray<LlamaBuildLine> => {
  const last = held.at(-1)?.seq ?? -1;
  const first = incoming[0]?.seq;
  if (first === undefined) return held;
  const all =
    first > last
      ? [...held, ...incoming]
      : [...new Map([...held, ...incoming].map((line) => [line.seq, line])).values()].toSorted((a, b) => a.seq - b.seq);
  return all.slice(-LLAMA_BUILD_LINES);
};

/** Two states of one run: its number starts over with llama-webui. */
const isSame = (a: LlamaBuildRun, b: LlamaBuildRun) => a.id === b.id && a.startedAt === b.startedAt;

export const buildName = (version: LlamaBuild['version']) => version.tag ?? `b${version.number}`;

/** What a build whose GPUs could not be listed is told with: it can be used, and may be fine. */
export const unlistedText = (reason: string) =>
  `The GPUs could not be listed: ${reason}. This can happen while llama-server is running.`;

/** The store of the builds of llama.cpp, making its calls through `calls`. */
export const makeLlamaCompileStore = ({ call }: LlamaCompileCalls) => {
  /** How many states of a run were pushed: a reply of the API is older than any that arrived during its call. */
  let pushed = 0;
  return create<LlamaCompileState>((set, get) => {
    const loadBuilds = async () => set({ builds: await call((api) => api.llamaBuild.builds()) });

    /** The run ended while this page followed it: said wherever the page is. */
    const announce = (run: LlamaBuildRun) => {
      const { buildId, version } = run;
      if (run.status === 'failed') toast.error(`llama.cpp ${buildName(version)}: ${run.error ?? 'the build failed'}`);
      if (run.status !== 'done' || buildId === null) return;
      const { devicesError } = run;
      const notify = devicesError === undefined ? toast.success : toast.warning;
      notify(`llama.cpp ${buildName(version)} is ready`, {
        ...(devicesError === undefined ? {} : { description: unlistedText(devicesError) }),
        action: { label: 'Use this build', onClick: () => void get().use({ id: buildId, version }) },
      });
    };

    return {
      run: null,
      lines: [],
      builds: null,
      working: null,

      async load() {
        const before = pushed;
        try {
          const [view] = await Promise.all([call((api) => api.llamaBuild.run()), loadBuilds()]);
          const { run, lines } = get();
          if (run === null || (view.run !== null && isSame(run, view.run))) {
            set({ run: pushed === before ? view.run : (run ?? view.run), lines: merge(view.lines, lines) });
          } else if (pushed === before) set({ run: view.run, lines: view.lines });
        } catch (e) {
          fail(e);
        }
      },

      receive(m) {
        const { run, lines } = get();
        if (m.type === 'llama-build-log') {
          if (run === null || run.id === m.payload.runId) set({ lines: merge(lines, m.payload.lines) });
          return;
        }
        pushed++;
        const next = m.payload;
        const same = run !== null && isSame(run, next);
        set({ run: next, lines: same ? lines : [] });
        if (same && run.status === 'running' && next.status !== 'running') {
          announce(next);
          loadBuilds().catch(() => {});
        }
      },

      async start(request) {
        if (get().working !== null) return;
        set({ working: 'start' });
        const before = pushed;
        try {
          const run = await call((api) => api.llamaBuild.start({ payload: request }));
          if (pushed === before) set({ run, lines: [] });
        } catch (e) {
          fail(e);
        } finally {
          set({ working: null });
        }
      },

      async cancel() {
        if (get().working !== null) return;
        set({ working: 'cancel' });
        try {
          set({ run: await call((api) => api.llamaBuild.cancel()) });
        } catch (e) {
          fail(e);
        } finally {
          set({ working: null });
        }
      },

      async use({ id, version }) {
        const before = useSettings.getState().settings?.binary;
        try {
          const settings = await call((api) => api.llamaBuild.use({ params: { id } }));
          useSettings.setState({ settings });
          const running = isRunning(useServer.getState().view);
          toast.success(`llama.cpp ${buildName(version)} is in use`, {
            description: [
              running ? 'llama-server keeps its build until it restarts.' : '',
              before !== undefined && before !== settings.binary ? `The binary was ${before}.` : '',
            ]
              .filter((text) => text !== '')
              .join(' '),
            ...(running ? { action: { label: 'Restart', onClick: () => void restartServer() } } : {}),
          });
          await Promise.all([loadBuilds(), useLlamaBuild.getState().load()]);
        } catch (e) {
          fail(e);
        }
      },

      async remove(id) {
        try {
          await call((api) => api.llamaBuild.remove({ params: { id } }));
          await loadBuilds();
        } catch (e) {
          fail(e);
        }
      },
    };
  });
};

export const useLlamaCompile = makeLlamaCompileStore({ call: webCall });

let started = false;
/** The `/ws` subscription (once): the run and its output; a reload on every (re)connect. */
export function startCompileSync(): void {
  if (started) return;
  started = true;
  const receive = (m: CompileMessage) => useLlamaCompile.getState().receive(m);
  onWs('llama-build-run', receive);
  onWs('llama-build-log', receive);
  useWs.subscribe((s, prev) => {
    if (s.status === 'open' && prev.status !== 'open') void useLlamaCompile.getState().load();
  });
}
