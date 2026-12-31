import {
  type BenchDevice,
  type BenchKind,
  type BenchLive,
  type BenchParams,
  type BenchRun,
  BenchSpec,
  type BenchStatus,
  defer,
  overrideRules,
  type Profile,
  RequestInvalid,
  requestInvalid,
  STRICT,
  shellQuote,
  type WsMessage,
  DEFAULT_SIZE,
} from '@llama-webui/shared';
import { Result, Schema } from 'effect';
import { toast } from 'sonner';
import { create } from 'zustand';
import { formatEnv, parseArgs, parseEnv } from '@/components/args/argsText';
import { errorMessage, errorTag, call as webCall } from './api';
import { plural } from './format';
import { makeInFlight, settle } from './inFlight';
import { onOpen, onWs, useWs } from './ws';

/** The form as typed: all text, converted on submit (the server validates and returns per-field errors). */
export interface BenchForm {
  kind: BenchKind;
  modelPath: string;
  mmprojPath: string;
  /** The draft model for speculative decoding (`-md`). */
  draftPath: string;
  /** `--spec-type`: types separated by commas. */
  specType: string;
  profileId: number | null;
  ngl: string;
  ncmoe: string;
  t: string;
  b: string;
  ub: string;
  dev: ReadonlyArray<string>;
  /** Split per checked device. */
  ts: Record<string, string>;
  /** -ts without a checked device (“57,50”): splits in the tool's device order. */
  tsAll: string;
  sm: string;
  fa: string;
  ctk: string;
  ctv: string;
  /** The -ot rules, one per line or separated by commas. */
  ot: string;
  p: string;
  n: string;
  r: string;
  serverArgs: string;
  /** The free llama-bench flags, in shell syntax. */
  benchArgs: string;
  /** `KEY=value` per line. */
  env: string;
}

export type FormField = keyof BenchForm;

export const EMPTY_FORM: BenchForm = {
  kind: 'bench',
  modelPath: '',
  mmprojPath: '',
  draftPath: '',
  specType: '',
  profileId: null,
  ngl: '',
  ncmoe: '',
  t: '',
  b: '',
  ub: '',
  dev: [],
  ts: {},
  tsAll: '',
  sm: '',
  fa: '',
  ctk: '',
  ctv: '',
  ot: '',
  p: String(DEFAULT_SIZE.p),
  n: String(DEFAULT_SIZE.n),
  r: String(DEFAULT_SIZE.r),
  serverArgs: '',
  benchArgs: '',
  env: '',
};

const str = (v: number | string | undefined) => (v === undefined ? '' : String(v));

/** The fields of a BenchSpec (or of a draft derived from a profile, which has no llama-bench flags nor variables). */
export function formFromSpec(
  s: Pick<BenchSpec, 'modelPath' | 'mmprojPath' | 'profileId' | 'params' | 'serverArgs'> &
    Partial<Pick<BenchSpec, 'kind' | 'draftPath' | 'specType' | 'p' | 'n' | 'r' | 'benchArgs' | 'env'>>,
  base: BenchForm = EMPTY_FORM,
): BenchForm {
  const p = s.params;
  const dev = p.dev ?? [];
  return {
    ...base,
    kind: s.kind ?? base.kind,
    modelPath: s.modelPath,
    mmprojPath: s.mmprojPath ?? '',
    draftPath: s.draftPath ?? '',
    specType: s.specType ?? '',
    profileId: s.profileId,
    ngl: str(p.ngl),
    ncmoe: str(p.ncmoe),
    t: str(p.t),
    b: str(p.b),
    ub: str(p.ub),
    dev,
    ts: Object.fromEntries(dev.map((d, i) => [d, str(p.ts?.[i])])),
    tsAll: dev.length === 0 ? (p.ts ?? []).join(',') : '',
    sm: p.sm ?? '',
    fa: p.fa ?? '',
    ctk: p.ctk ?? '',
    ctv: p.ctv ?? '',
    ot: (p.ot ?? []).join('\n'),
    p: s.p !== undefined ? String(s.p) : base.p,
    n: s.n !== undefined ? String(s.n) : base.n,
    r: s.r !== undefined ? String(s.r) : base.r,
    serverArgs: shellQuote(s.serverArgs),
    benchArgs: s.benchArgs !== undefined ? shellQuote(s.benchArgs) : base.benchArgs,
    env: s.env !== undefined ? formatEnv(s.env) : base.env,
  };
}

/** Typed number (empty = absent; unparsable text is sent as is so the server explains). */
const num = (v: string): number | string | undefined => {
  const t = v.trim();
  if (t === '') return undefined;
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
};

/** The `spec` body of POST /api/bench/run; unparsable flags or variables → local error on their field. */
export function specFromForm(f: BenchForm): { spec: Record<string, unknown> } | { field: FormField; error: string } {
  const split = parseArgs(f.serverArgs);
  if (!Array.isArray(split)) return { field: 'serverArgs', error: split.error };
  const benchArgs = parseArgs(f.benchArgs);
  if (!Array.isArray(benchArgs)) return { field: 'benchArgs', error: benchArgs.error };
  const env = parseEnv(f.env);
  if ('error' in env) return { field: 'env', error: env.error };
  const params: Record<string, unknown> = {};
  const set = (k: keyof BenchParams, v: unknown) => {
    if (v !== undefined && v !== '') params[k] = v;
  };
  const ngl = f.ngl.trim();
  set('ngl', ngl === 'all' || ngl === 'auto' ? ngl : num(ngl));
  set('ncmoe', num(f.ncmoe));
  set('t', num(f.t));
  set('b', num(f.b));
  set('ub', num(f.ub));
  if (f.dev.length > 0) {
    set('dev', f.dev);
    const ts = f.dev.map((d) => num(f.ts[d] ?? ''));
    if (ts.some((x) => x !== undefined))
      set(
        'ts',
        ts.map((x) => x ?? 0),
      );
  } else {
    const ts = f.tsAll.split(/[\s,/]+/).filter(Boolean);
    if (ts.length > 0)
      set(
        'ts',
        ts.map((x) => num(x)),
      );
  }
  set('sm', f.sm);
  set('fa', f.fa);
  set('ctk', f.ctk);
  set('ctv', f.ctv);
  const ot = overrideRules(f.ot);
  if (ot.length > 0) set('ot', ot);
  return {
    spec: {
      kind: f.kind,
      modelPath: f.modelPath.trim(),
      // Kept for llama-bench too (which ignores it): “Create profile” or “Restart” as a server need it.
      mmprojPath: f.mmprojPath.trim() || null,
      // The same for the draft model and its spec type.
      draftPath: f.draftPath.trim() || null,
      specType: f.specType.trim() || null,
      profileId: f.profileId,
      params,
      serverArgs: split,
      benchArgs,
      env,
      p: num(f.p),
      n: num(f.n),
      r: num(f.r),
    },
  };
}

/**
 * Form field targeted by an issue path of the spec (`["params", "ngl"]` → “ngl”, `["serverArgs", "2"]` →
 * “serverArgs”); a path of the request body (`["spec", …]`) is read from the spec down.
 */
function fieldOf(path: ReadonlyArray<string | number>): string {
  const [a, b] = path[0] === 'spec' ? path.slice(1) : path;
  if (a === 'params' && typeof b === 'string') return b;
  return typeof a === 'string' ? a : 'modelPath';
}

/** A key of the form (an issue's path may name a part of the spec the form has no field for). */
const isFormField = (key: string): key is FormField => Object.hasOwn(EMPTY_FORM, key);

/** The spec as the server decodes it (strict, every issue): the form's typed values checked before any request. */
const decodeSpec = Schema.decodeUnknownResult(BenchSpec, STRICT);

/** The issues of a `RequestInvalid` refusal, none for another error. */
const issuesOf = (e: unknown): ReadonlyArray<{ readonly path: ReadonlyArray<string>; readonly message: string }> =>
  errorTag(e) === 'RequestInvalid' && e instanceof RequestInvalid ? e.issues : [];

export interface BenchFilters {
  kind: BenchKind | 'all';
  model: string;
  status: BenchStatus | 'all';
  /** “none”: one-off runs only (default); “all”: including sweep runs. */
  sweeps: 'none' | 'all';
}

/** Maximum number of runs loaded (the server caps it too). */
const HISTORY_LIMIT = 500;

interface BenchState {
  runs: BenchRun[];
  live: BenchLive | null;
  loaded: boolean;
  devices: BenchDevice[] | null;
  filters: BenchFilters;
  form: BenchForm;
  errors: Partial<Record<FormField, string>>;
  selected: number[];
  launching: boolean;
  load: () => Promise<void>;
  loadDevices: () => Promise<void>;
  setFilters: (f: Partial<BenchFilters>) => void;
  setForm: (patch: Partial<BenchForm>) => void;
  fromProfile: (id: number | null) => Promise<void>;
  rerun: (run: BenchRun) => void;
  /** “confirm”: the managed server is running, the client must ask before retrying with stopServer. */
  launch: (stopServer?: boolean) => Promise<'ok' | 'confirm' | 'error'>;
  cancel: () => Promise<void>;
  remove: (id: number) => Promise<void>;
  removeFailed: () => Promise<void>;
  toProfile: (id: number) => Promise<Profile | null>;
  toggle: (id: number) => void;
  /**
   * Selects a run and lets the history show it: every filter cleared, the oldest of a full selection dropped. Tells
   * whether the history has it; `replaced` when another run was asked for meanwhile.
   */
  reveal: (id: number) => Promise<'shown' | 'missing' | 'failed' | 'replaced'>;
  /** A message of the runs (`bench-run`, `bench-progress`, `bench-deleted`). */
  receive: (m: BenchMessage) => void;
}

/** How many runs the comparison takes. */
export const MAX_COMPARE = 4;

/** The messages of the runs on the push channel. */
type BenchMessage = Extract<WsMessage, { type: 'bench-run' | 'bench-progress' | 'bench-deleted' }>;

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface BenchCalls {
  readonly call: typeof webCall;
}

const fail = (e: unknown) => void toast.error(errorMessage(e));

/** The bench's store, making its calls through `calls`. */
export const makeBenchStore = ({ call }: BenchCalls) => {
  /** What `receive` changes while the runs are read. */
  const inFlight = makeInFlight<BenchRun, BenchLive | null>();
  /** The last read of the runs, and the last draft asked for the form: an older answer is dropped. */
  let loadSeq = 0;
  let draftSeq = 0;
  /** The last run asked to be shown: an older one stops there. */
  let revealSeq = 0;
  /** Whether the list shows a run: those of the sweeps only when they are asked for. */
  const shown = (run: BenchRun, filters: BenchFilters) => run.sweepId === null || filters.sweeps === 'all';

  return create<BenchState>()((set, get) => {
    /** Reads the runs and the live run; what a later read replaced is dropped. */
    const read = async (): Promise<'done' | 'replaced' | 'failed'> => {
      const seq = ++loadSeq;
      try {
        const { reply, touched } = await inFlight.during(() =>
          call((api) => api.bench.runs({ query: { sweep: get().filters.sweeps, limit: String(HISTORY_LIMIT) } })),
        );
        if (seq !== loadSeq) return 'replaced';
        const { listed, added } = settle(reply.runs, touched);
        // The newest first, as the server lists them.
        const runs = [...added.filter((run) => shown(run, get().filters)).toSorted((a, b) => b.id - a.id), ...listed];
        const live = touched.live ? touched.live.value : reply.live;
        set({ runs, live, loaded: true, selected: get().selected.filter((id) => runs.some((r) => r.id === id)) });
        return 'done';
      } catch (e) {
        fail(e);
        return 'failed';
      }
    };
    return {
      runs: [],
      live: null,
      loaded: false,
      devices: null,
      filters: { kind: 'all', model: 'all', status: 'all', sweeps: 'none' },
      form: EMPTY_FORM,
      errors: {},
      selected: [],
      launching: false,

      async load() {
        await read();
      },

      async loadDevices() {
        try {
          set({ devices: [...(await call((api) => api.bench.devices()))] });
        } catch {
          set({ devices: [] });
        }
      },

      setFilters(f) {
        const prev = get().filters;
        set({ filters: { ...prev, ...f } });
        if (f.sweeps && f.sweeps !== prev.sweeps) void get().load();
      },

      setForm(patch) {
        const errors = { ...get().errors };
        for (const k of Object.keys(patch).filter(isFormField)) delete errors[k];
        set({ form: { ...get().form, ...patch }, errors });
      },

      async fromProfile(id) {
        const { form } = get();
        const seq = ++draftSeq;
        if (id === null) {
          set({ form: { ...form, profileId: null }, errors: {} });
          return;
        }
        try {
          const draft = await call((api) => api.bench.fromProfile({ params: { id } }));
          if (seq !== draftSeq) return;
          set({
            form: formFromSpec(draft, { ...EMPTY_FORM, kind: form.kind, p: form.p, n: form.n, r: form.r }),
            errors: {},
          });
        } catch (e) {
          if (seq === draftSeq) fail(e);
        }
      },

      rerun(run) {
        draftSeq++;
        set({ form: formFromSpec(run.spec), errors: {} });
      },

      async launch(stopServer = false) {
        const built = specFromForm(get().form);
        if ('error' in built) {
          set({ errors: { [built.field]: built.error } });
          return 'error';
        }
        /** Each issue on the field it names, the first one kept. */
        const showIssues = (
          issues: ReadonlyArray<{ readonly path: ReadonlyArray<string>; readonly message: string }>,
        ) => {
          const errors: Partial<Record<FormField, string>> = {};
          for (const i of issues) {
            // A part without a field shows nowhere
            const field = fieldOf(i.path);
            if (isFormField(field)) errors[field] ??= i.message;
          }
          set({ errors });
        };
        const decoded = decodeSpec(built.spec);
        if (Result.isFailure(decoded)) {
          showIssues(requestInvalid(decoded.failure.issue).issues);
          return 'error';
        }
        const spec = decoded.success;
        set({ launching: true });
        using _launching = defer(() => set({ launching: false }));
        try {
          const run = await call((api) => api.bench.run({ payload: { spec, stopServer } }));
          // The run's `bench-run` message may have come first: added only when it is not listed yet.
          const { runs, filters } = get();
          const listed = runs.some((r) => r.id === run.id) || !shown(run, filters);
          set({ errors: {}, runs: listed ? runs : [run, ...runs] });
          return 'ok';
        } catch (e) {
          if (errorTag(e) === 'ServerRunning') return 'confirm';
          const issues = issuesOf(e);
          if (issues.length > 0) showIssues(issues);
          else fail(e);
          return 'error';
        }
      },

      async cancel() {
        const live = get().live;
        if (!live) return;
        try {
          await call((api) => api.bench.cancel({ params: { id: live.runId } }));
        } catch (e) {
          fail(e);
        }
      },

      async remove(id) {
        try {
          await call((api) => api.bench.remove({ params: { id } }));
          set({ runs: get().runs.filter((r) => r.id !== id), selected: get().selected.filter((s) => s !== id) });
        } catch (e) {
          fail(e);
        }
      },

      async removeFailed() {
        try {
          const { deleted } = await call((api) => api.bench.deleteFailed({ query: { failed: '1' } }));
          toast.success(deleted === 0 ? 'No failed runs' : `${deleted} ${plural(deleted, 'run')} deleted`);
          await get().load();
        } catch (e) {
          fail(e);
        }
      },

      async toProfile(id) {
        try {
          const p = await call((api) => api.bench.toProfile({ params: { id } }));
          toast.success(`Profile “${p.name}” created`);
          return p;
        } catch (e) {
          fail(e);
          return null;
        }
      },

      toggle(id) {
        const s = get().selected;
        set({ selected: s.includes(id) ? s.filter((x) => x !== id) : [...s, id] });
      },

      async reveal(id) {
        set({ filters: { kind: 'all', model: 'all', status: 'all', sweeps: 'all' } });
        const seq = ++revealSeq;
        const isLast = () => seq === revealSeq;
        let outcome = await read();
        // Two of them reading again would replace each other's read without end.
        while (outcome === 'replaced' && isLast()) outcome = await read();
        if (!isLast()) return 'replaced';
        if (outcome === 'failed') return 'failed';
        const { runs, selected } = get();
        if (!runs.some((r) => r.id === id)) return 'missing';
        if (!selected.includes(id)) set({ selected: [...selected.slice(1 - MAX_COMPARE), id] });
        return 'shown';
      },

      receive(m) {
        switch (m.type) {
          case 'bench-progress':
            inFlight.progressed(m.payload);
            set({ live: m.payload });
            return;
          case 'bench-run': {
            const run = m.payload;
            inFlight.changed(run);
            const { runs, filters } = get();
            if (!shown(run, filters)) return;
            const i = runs.findIndex((r) => r.id === run.id);
            set({ runs: i === -1 ? [run, ...runs] : runs.map((r) => (r.id === run.id ? run : r)) });
            return;
          }
          case 'bench-deleted': {
            const gone = new Set(m.payload.ids);
            inFlight.deleted(gone);
            const { runs, selected } = get();
            set({ runs: runs.filter((r) => !gone.has(r.id)), selected: selected.filter((id) => !gone.has(id)) });
          }
        }
      },
    };
  });
};

export const useBench = makeBenchStore({ call: webCall });

let started = false;
/** WS subscription (once): progress, created or finished runs; reload on every (re)connect. */
export function startBenchSync(): void {
  if (started) return;
  started = true;
  const receive = (m: BenchMessage) => useBench.getState().receive(m);
  onWs('bench-progress', receive);
  onWs('bench-run', receive);
  onWs('bench-deleted', receive);
  onOpen(useWs, () => void useBench.getState().load());
}

export const PHASE_LABEL: Record<BenchLive['phase'], string> = {
  'stopping-server': 'Stopping server',
  loading: 'Loading',
  warmup: 'Warming up',
  prompt: 'Prompt',
  generation: 'Generating',
  measure: 'Measuring',
  'restarting-server': 'Restarting server',
};

export const STATUS_LABEL: Record<BenchStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  ok: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

export const KIND_LABEL: Record<BenchKind, string> = { bench: 'llama-bench', server: 'server' };
