import {
  benchArgIssue,
  type BenchDevice,
  type BenchLive,
  type BenchParams,
  type BenchRun,
  type ChecksReport,
  type DiskSpeed,
  defer,
  type DraftType,
  draftTypeOf,
  type Estimate,
  gpuDevices,
  type PlanResult,
  type Profile,
  serverArgIssue,
  shellQuote,
  specTypeFor,
  specTypeIssue,
  type Sweep,
  type SweepLive,
  type SweepSpace,
  type SweepSpec,
  type TuningHardware,
  withCtx,
} from '@llama-webui/shared';
import { Option } from 'effect';
import { toast } from 'sonner';
import { create } from 'zustand';
import { parseArgs, parseEnv } from '@/components/args/argsText';
import { call, errorMessage, errorTag } from './api';
import { debugStore } from './debug/stores';
import { formatShortDate } from './format';
import { applyEmits, type EmitChoice, type EmitChoices, NO_CHOICES } from './presetEmits';
import { onWs, useWs } from './ws';

interface TuningState {
  hardware: TuningHardware | null;
  modelPath: string | null;
  mmprojPath: string | null;
  /** The draft model for speculative decoding (`-md`), and its `--spec-type`. */
  draftPath: string | null;
  specType: string | null;
  profileId: number | null;
  /** Profile server flags outside the measurable fields (-c, --jinja…): kept in the sweep and the created profile. */
  serverArgs: ReadonlyArray<string>;
  /** Free llama-bench flags, passed to every llama-bench run of the sweep. */
  benchArgs: ReadonlyArray<string>;
  /** The sweep's variables, over those of Settings and of the source profile. */
  env: Readonly<Record<string, string>>;
  /**
   * The three fields above and the spec type as they are typed. A text that does not parse or holds a refused flag
   * leaves its field at its last valid value, and no sweep starts until it is fixed (`invalidTexts`).
   */
  texts: Readonly<Record<TextField, string>>;
  /** Profile flags the estimator sets itself (-ngl, -ctk…): replaced by the recommendation unless pinned. */
  profileParams: BenchParams;
  /** The slug of the selected preset, shipped or not. */
  preset: string;
  /** What the user chose for the flags and variables of the preset (left out, forced): cleared by another preset. */
  emitChoices: EmitChoices;
  pinned: Partial<BenchParams>;
  estimate: Estimate | null;
  estimating: boolean;
  estimateError: string | null;
  base: BenchParams;
  space: SweepSpace;
  includeUnfit: boolean;
  run: { name: string; p: number; n: number; r: number };
  plan: PlanResult | null;
  planning: boolean;
  planError: string | null;
  launching: boolean;
  sweeps: ReadonlyArray<Sweep>;
  sweepsLoaded: boolean;
  current: { sweep: Sweep; runs: ReadonlyArray<BenchRun> } | null;
  sweepLive: SweepLive | null;
  live: BenchLive | null;
  checks: ChecksReport | null;
  checksModel: string | null;
  checksLoading: boolean;
  diskSpeed: DiskSpeed | null;
  measuring: boolean;

  loadHardware: () => Promise<void>;
  setModel: (path: string | null, mmproj?: string | null) => void;
  /** The draft model (none: null); an empty spec type gets the one `draftType` (or the file's name) calls for. */
  setDraft: (path: string | null, draftType?: DraftType | null) => void;
  fromProfile: (id: number | null) => Promise<void>;
  setText: (field: TextField, text: string) => void;
  setPreset: (slug: string) => void;
  /** A preset was saved: the estimate and the plan again when it is the selected one, the choices of its flags kept. */
  presetEdited: (slug: string) => void;
  chooseEmit: (kind: 'flag' | 'env', name: string, choice: EmitChoice | null) => void;
  resetEmitChoices: () => void;
  /** The listed presets' slugs: a selected preset that is not among them gives way to `chat`. */
  presetGone: (slugs: ReadonlyArray<string>) => void;
  pin: (patch: Partial<BenchParams>) => void;
  unpin: (key: keyof BenchParams) => void;
  setSpace: (patch: Partial<SweepSpace>) => void;
  setBase: (base: BenchParams) => void;
  setIncludeUnfit: (v: boolean) => void;
  setRun: (patch: Partial<TuningState['run']>) => void;
  suggestSpace: () => void;
  /**
   * `presetName` names a sweep that has no name; `namesOf` gives every name of a flag (the catalog of the page) to put
   * the preset's flags under the page's.
   */
  launch: (options: LaunchOptions) => Promise<'ok' | 'confirm' | 'error'>;
  loadSweeps: () => Promise<void>;
  open: (id: number | null) => Promise<void>;
  cancelSweep: (id: number) => Promise<void>;
  resume: (id: number, stopServer?: boolean) => Promise<'ok' | 'confirm' | 'error'>;
  validate: (id: number, n: number, stopServer?: boolean) => Promise<'ok' | 'confirm' | 'error'>;
  removeSweep: (id: number) => Promise<void>;
  toProfile: (runId: number) => Promise<Profile | null>;
  loadChecks: (modelPath: string | null) => Promise<void>;
  measureDisk: (modelPath: string) => Promise<void>;
}

interface LaunchOptions {
  readonly presetName: string;
  readonly namesOf?: ((flag: string) => ReadonlyArray<string>) | undefined;
  readonly stopServer?: boolean;
}

const fail = (e: unknown) => void toast.error(errorMessage(e));
const DEBOUNCE_MS = 300;
let estimateTimer: ReturnType<typeof setTimeout> | null = null;
let planTimer: ReturnType<typeof setTimeout> | null = null;
let estimateSeq = 0;
let planSeq = 0;

const modelName = (p: string) =>
  p
    .split('/')
    .pop()!
    .replace(/\.gguf$/, '');

/** An action that takes the gate: a `ServerRunning` refusal → the client asks for confirmation. */
async function guarded(fn: () => Promise<unknown>): Promise<'ok' | 'confirm' | 'error'> {
  try {
    await fn();
    return 'ok';
  } catch (e) {
    if (errorTag(e) === 'ServerRunning') return 'confirm';
    fail(e);
    return 'error';
  }
}

/** The profile's flags that the recommendation replaces: those not pinned to the same value. */
export function replacedProfileParams(profile: BenchParams, pinned: Partial<BenchParams>): BenchParams {
  const out: Record<string, unknown> = {};
  const pins: Readonly<Record<string, unknown>> = pinned;
  for (const [k, v] of Object.entries(profile)) if (JSON.stringify(pins[k]) !== JSON.stringify(v)) out[k] = v;
  return out;
}

/** Static -ot patterns: they send MoE experts to RAM (llama.cpp applies the first matching rule). */
const OT_TO_CPU = ['exps=CPU', 'blk\\.(\\d|1\\d)\\.ffn_.*_exps=CPU', 'blk\\.[0-9]\\.ffn_.*_exps=CPU'];

/** -ot suggestions: the RAM patterns, then the experts on each dedicated card of this machine (#23). */
export function otSuggestions(devices: ReadonlyArray<BenchDevice>): string[] {
  return [...OT_TO_CPU, ...gpuDevices(devices).map((d) => `ffn_.*_exps=${d.id}`)];
}

/**
 * The fields of the Model card typed as text: the other server flags, the llama-bench flags, the variables, the spec
 * type.
 */
export type TextField = 'serverArgs' | 'benchArgs' | 'env' | 'specType';
const TEXT_FIELDS = ['serverArgs', 'benchArgs', 'env', 'specType'] as const;

/** What `text` gives its field; undefined when it does not parse or holds a flag its field refuses. */
function fromText(field: TextField, text: string): Partial<Pick<TuningState, TextField>> | undefined {
  if (field === 'env') {
    const env = parseEnv(text);
    return 'error' in env ? undefined : { env };
  }
  if (field === 'specType') {
    const specType = text.trim();
    if (specType === '') return { specType: null };
    return Option.isSome(specTypeIssue(specType)) ? undefined : { specType };
  }
  const args = parseArgs(text);
  const issue = field === 'serverArgs' ? serverArgIssue : benchArgIssue;
  if (!Array.isArray(args) || args.some((arg) => Option.isSome(issue(arg)))) return undefined;
  return field === 'serverArgs' ? { serverArgs: args } : { benchArgs: args };
}

/** The fields whose text is not what the sweep would run with: the editor under each says why. */
export function invalidTexts(texts: TuningState['texts']): TextField[] {
  return TEXT_FIELDS.filter((field) => fromText(field, texts[field]) === undefined);
}

type SweepForm = Pick<
  TuningState,
  | 'run'
  | 'mmprojPath'
  | 'draftPath'
  | 'specType'
  | 'profileId'
  | 'preset'
  | 'base'
  | 'space'
  | 'serverArgs'
  | 'benchArgs'
  | 'env'
  | 'estimate'
  | 'emitChoices'
  | 'includeUnfit'
>;

/**
 * The spec a plan or a launch sends: the state's fields, the preset's flags and variables under the page's as the user
 * chose them (`applyEmits`), `-c` from the recommendation when the flags set none. A sweep without a name takes its
 * model, `presetName` and the date; a plan, which does not read the name, passes no preset.
 */
export function sweepSpecOf(
  state: SweepForm,
  modelPath: string,
  options: {
    readonly presetName?: string | undefined;
    readonly namesOf?: ((flag: string) => ReadonlyArray<string>) | undefined;
  } = {},
): SweepSpec {
  const { presetName, namesOf } = options;
  const model = modelName(modelPath);
  const applied =
    state.estimate === null
      ? { args: state.serverArgs, env: state.env }
      : applyEmits({
          emits: state.estimate.emits,
          serverArgs: state.serverArgs,
          env: state.env,
          choices: state.emitChoices,
          namesOf,
        });
  return {
    name:
      state.run.name.trim() ||
      (presetName === undefined ? model : `${model} · ${presetName} · ${formatShortDate(new Date())}`),
    modelPath,
    mmprojPath: state.mmprojPath,
    draftPath: state.draftPath,
    specType: state.specType,
    profileId: state.profileId,
    preset: state.preset,
    base: state.base,
    space: state.space,
    // The recommendation's context when the profile sets none: the validation would get the model's full one (#24).
    serverArgs: withCtx(applied.args, state.estimate?.ctx),
    benchArgs: state.benchArgs,
    env: applied.env,
    p: state.run.p,
    n: state.run.n,
    r: state.run.r,
    includeUnfit: state.includeUnfit,
  };
}

export const useTuning = create<TuningState>()((set, get) => {
  const scheduleEstimate = () => {
    if (estimateTimer) clearTimeout(estimateTimer);
    estimateTimer = setTimeout(() => void runEstimate(), DEBOUNCE_MS);
  };
  const runEstimate = async () => {
    const { modelPath, mmprojPath, draftPath, preset, pinned } = get();
    if (!modelPath) {
      set({ estimate: null, estimating: false, estimateError: null });
      return;
    }
    const seq = ++estimateSeq;
    set({ estimating: true });
    using _estimating = defer(() => {
      if (seq === estimateSeq) set({ estimating: false });
    });
    try {
      const estimate = await call((api) =>
        api.tuning.estimate({ payload: { modelPath, mmprojPath, draftPath, preset, pinned } }),
      );
      if (seq === estimateSeq) set({ estimate, estimateError: null });
    } catch (e) {
      if (seq === estimateSeq) set({ estimate: null, estimateError: errorMessage(e) });
    }
  };
  const schedulePlan = () => {
    if (planTimer) clearTimeout(planTimer);
    planTimer = setTimeout(() => void runPlan(), DEBOUNCE_MS);
  };
  const runPlan = async () => {
    const { modelPath } = get();
    if (!modelPath) {
      set({ plan: null, planError: null });
      return;
    }
    const seq = ++planSeq;
    set({ planning: true });
    using _planning = defer(() => {
      if (seq === planSeq) set({ planning: false });
    });
    try {
      const plan = await call((api) => api.tuning.plan({ payload: { spec: sweepSpecOf(get(), modelPath) } }));
      if (seq === planSeq) set({ plan, planError: null });
    } catch (e) {
      if (seq === planSeq) set({ plan: null, planError: errorMessage(e) });
    }
  };
  const refresh = () => {
    scheduleEstimate();
    schedulePlan();
  };

  return {
    hardware: null,
    modelPath: null,
    mmprojPath: null,
    draftPath: null,
    specType: null,
    profileId: null,
    serverArgs: [],
    benchArgs: [],
    env: {},
    texts: { serverArgs: '', benchArgs: '', env: '', specType: '' },
    profileParams: {},
    preset: 'chat',
    emitChoices: NO_CHOICES,
    pinned: {},
    estimate: null,
    estimating: false,
    estimateError: null,
    base: {},
    space: {},
    includeUnfit: false,
    run: { name: '', p: 512, n: 128, r: 3 },
    plan: null,
    planning: false,
    planError: null,
    launching: false,
    sweeps: [],
    sweepsLoaded: false,
    current: null,
    sweepLive: null,
    live: null,
    checks: null,
    checksModel: null,
    checksLoading: false,
    diskSpeed: null,
    measuring: false,

    async loadHardware() {
      try {
        set({ hardware: await call((api) => api.tuning.hardware()) });
      } catch (e) {
        fail(e);
      }
    },

    setModel(path, mmproj = null) {
      set({ modelPath: path, mmprojPath: mmproj, estimate: null, plan: null });
      refresh();
    },

    setDraft(path, draftType) {
      const { specType, texts } = get();
      const fill = path !== null && specType === null && texts.specType.trim() === '';
      const filled = specTypeFor(draftType === undefined ? draftTypeOf(path ?? '') : draftType);
      set({
        draftPath: path,
        ...(fill ? { specType: filled, texts: { ...texts, specType: filled } } : {}),
        estimate: null,
        plan: null,
      });
      refresh();
    },

    async fromProfile(id) {
      if (id === null) {
        set({
          profileId: null,
          draftPath: null,
          specType: null,
          serverArgs: [],
          benchArgs: [],
          env: {},
          texts: { serverArgs: '', benchArgs: '', env: '', specType: '' },
          profileParams: {},
        });
        return;
      }
      try {
        const d = await call((api) => api.bench.fromProfile({ params: { id } }));
        set({
          profileId: id,
          modelPath: d.modelPath,
          mmprojPath: d.mmprojPath,
          draftPath: d.draftPath,
          specType: d.specType,
          serverArgs: d.serverArgs,
          texts: { ...get().texts, serverArgs: shellQuote(d.serverArgs), specType: d.specType ?? '' },
          profileParams: d.params,
          estimate: null,
          plan: null,
        });
        refresh();
      } catch (e) {
        fail(e);
      }
    },

    setText(field, text) {
      const typed = fromText(field, text);
      const before = JSON.stringify(get()[field]);
      set({ texts: { ...get().texts, [field]: text }, ...typed });
      if (typed !== undefined && JSON.stringify(get()[field]) !== before) schedulePlan();
    },

    setPreset(preset) {
      set({ preset, emitChoices: NO_CHOICES });
      refresh();
    },

    presetEdited(slug) {
      if (slug === get().preset) refresh();
    },

    chooseEmit(kind, name, choice) {
      const key = kind === 'flag' ? 'flags' : 'env';
      const { [name]: _gone, ...rest } = get().emitChoices[key];
      set({ emitChoices: { ...get().emitChoices, [key]: choice === null ? rest : { ...rest, [name]: choice } } });
      schedulePlan();
    },

    resetEmitChoices() {
      set({ emitChoices: NO_CHOICES });
      schedulePlan();
    },

    presetGone(slugs) {
      if (!slugs.includes(get().preset)) get().setPreset('chat');
    },

    pin(patch) {
      set({ pinned: { ...get().pinned, ...patch } });
      scheduleEstimate();
    },

    unpin(key) {
      const pinned = { ...get().pinned };
      delete pinned[key];
      set({ pinned });
      scheduleEstimate();
    },

    setSpace(patch) {
      const space = { ...get().space, ...patch } as Record<string, unknown>;
      for (const k of Object.keys(space))
        if (space[k] === undefined || (Array.isArray(space[k]) && (space[k] as unknown[]).length === 0))
          delete space[k];
      set({ space });
      schedulePlan();
    },

    setBase(base) {
      set({ base });
      schedulePlan();
    },

    setIncludeUnfit(includeUnfit) {
      set({ includeUnfit });
      schedulePlan();
    },

    setRun(patch) {
      set({ run: { ...get().run, ...patch } });
      schedulePlan();
    },

    suggestSpace() {
      const { estimate } = get();
      if (!estimate) return;
      // The preset's search space, resolved by the server with the estimate
      set({ base: estimate.params, space: estimate.space });
      schedulePlan();
    },

    async launch({ presetName, namesOf, stopServer = false }) {
      set({ launching: true });
      using _launching = defer(() => set({ launching: false }));
      const { modelPath, texts } = get();
      // A field in error would run the sweep with its last valid value, not with what is typed
      if (!modelPath || invalidTexts(texts).length > 0) return 'error';
      return await guarded(async () => {
        const r = await call((api) =>
          api.sweeps.create({ payload: { spec: sweepSpecOf(get(), modelPath, { presetName, namesOf }), stopServer } }),
        );
        set({ run: { ...get().run, name: '' } });
        await get().open(r.sweep.id);
      });
    },

    async loadSweeps() {
      try {
        const { sweeps, live } = await call((api) => api.sweeps.list());
        set({ sweeps, sweepLive: live, sweepsLoaded: true });
        const cur = get().current;
        if (cur) await get().open(cur.sweep.id);
      } catch (e) {
        fail(e);
      }
    },

    async open(id) {
      if (id === null) {
        set({ current: null });
        return;
      }
      try {
        set({ current: await call((api) => api.sweeps.get({ params: { id } })) });
      } catch (e) {
        if (errorTag(e) === 'SweepNotFound') set({ current: null });
        else fail(e);
      }
    },

    async cancelSweep(id) {
      try {
        await call((api) => api.sweeps.cancel({ params: { id } }));
      } catch (e) {
        fail(e);
      }
    },

    resume: (id, stopServer = false) =>
      guarded(() => call((api) => api.sweeps.resume({ params: { id }, payload: { stopServer } }))),

    validate: (id, n, stopServer = false) =>
      guarded(() => call((api) => api.sweeps.validate({ params: { id }, payload: { n, stopServer } }))),

    async removeSweep(id) {
      try {
        await call((api) => api.sweeps.remove({ params: { id } }));
        dropSweep(id);
      } catch (e) {
        fail(e);
      }
    },

    async toProfile(runId) {
      try {
        const p = await call((api) => api.bench.toProfile({ params: { id: runId } }));
        toast.success(`Profile “${p.name}” created`);
        return p;
      } catch (e) {
        fail(e);
        return null;
      }
    },

    async loadChecks(modelPath) {
      set({ checksLoading: true, checksModel: modelPath });
      using _loading = defer(() => set({ checksLoading: false }));
      try {
        const checks = await call((api) => api.tuning.checks({ query: modelPath ? { model: modelPath } : {} }));
        if (get().checksModel === modelPath) set({ checks });
      } catch (e) {
        fail(e);
      }
    },

    async measureDisk(modelPath) {
      set({ measuring: true });
      using _measuring = defer(() => set({ measuring: false }));
      try {
        const diskSpeed = await call((api) => api.tuning.diskSpeed({ payload: { modelPath } }));
        set({ diskSpeed });
        await get().loadChecks(modelPath);
      } catch (e) {
        fail(e);
      }
    },
  };
});

function dropSweep(id: number) {
  const s = useTuning.getState();
  useTuning.setState({
    sweeps: s.sweeps.filter((x) => x.id !== id),
    current: s.current?.sweep.id === id ? null : s.current,
  });
}

let started = false;
/** WS subscription (once): sweeps, progress, runs of the open sweep; reload on every (re)connect. */
export function startTuningSync(): void {
  if (started) return;
  started = true;
  onWs('sweep-progress', (m) => useTuning.setState({ sweepLive: m.payload }));
  onWs('bench-progress', (m) => useTuning.setState({ live: m.payload }));
  onWs('sweep', ({ payload: sweep }) => {
    const { sweeps, current } = useTuning.getState();
    const i = sweeps.findIndex((s) => s.id === sweep.id);
    useTuning.setState({
      sweeps: i === -1 ? [sweep, ...sweeps] : sweeps.map((s) => (s.id === sweep.id ? sweep : s)),
      current: current?.sweep.id === sweep.id ? { ...current, sweep } : current,
    });
  });
  onWs('bench-run', ({ payload: run }) => {
    const { current } = useTuning.getState();
    if (!current || run.sweepId !== current.sweep.id) return;
    const i = current.runs.findIndex((r) => r.id === run.id);
    const runs =
      i === -1
        ? [...current.runs, run].toSorted((a, b) => a.id - b.id)
        : current.runs.map((r) => (r.id === run.id ? run : r));
    useTuning.setState({ current: { ...current, runs } });
  });
  onWs('bench-deleted', ({ payload: { ids } }) => {
    const { current } = useTuning.getState();
    if (current) useTuning.setState({ current: { ...current, runs: current.runs.filter((r) => !ids.includes(r.id)) } });
  });
  onWs('sweep-deleted', ({ payload: { id } }) => dropSweep(id));
  useWs.subscribe((s, prev) => {
    if (s.status === 'open' && prev.status !== 'open') void useTuning.getState().loadSweeps();
  });
}

debugStore('tuning', useTuning);
