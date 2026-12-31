import { type BenchDevice, type Estimate, SWEEP_NAME_MAX, type Sweep } from '@llama-webui/shared';
import { afterEach, expect, test, vi } from 'vitest';
import {
  invalidTexts,
  nearbyNcmoe,
  otSuggestions,
  parseOverrides,
  receiveTuning,
  replacedProfileParams,
  sweepSpecOf,
  useTuning,
  splitMoePlacement,
} from './tuning';

/** The requests a test left unanswered, ended with it. */
const unanswered = new Set<() => void>();

afterEach(async () => {
  for (const end of unanswered) end();
  unanswered.clear();
  // Their stores read the failure before the state is reset.
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useTuning.setState(useTuning.getInitialState());
});

const dev = (id: string, name: string, totalMib: number): BenchDevice => ({
  id,
  name,
  totalMib,
  freeMib: totalMib,
  backend: id.replace(/\d+$/, ''),
});

test('-ot suggestions name the dedicated cards of this machine, not a hard-coded device (#23)', () => {
  const devices = [
    dev('CUDA0', 'NVIDIA GeForce RTX 4090', 24000),
    dev('ROCm0', 'AMD Radeon Graphics', 30000),
    dev('Vulkan0', 'NVIDIA GeForce RTX 4090', 24500),
  ];
  const s = otSuggestions(devices);
  expect(s).toContain('exps=CPU');
  expect(s).toContain('ffn_.*_exps=CUDA0');
  expect(s.some((x) => x.includes('Vulkan3'))).toBe(false);
  // Neither the iGPU nor the Vulkan copy of the CUDA card.
  expect(s.filter((x) => !x.endsWith('=CPU'))).toEqual(['ffn_.*_exps=CUDA0']);
});

test('several -ot rules separated by commas are one value of the space (#271)', () => {
  expect(parseOverrides(' exps=CPU ')).toEqual(['exps=CPU']);
  expect(parseOverrides('a=CUDA0, b=CPU')).toEqual(['a=CUDA0', 'b=CPU']);
  for (const text of ['a=CPU,b', 'a=CPU;b=CPU', ','])
    expect(parseOverrides(text)).toBe('pattern=buffer (e.g. exps=CPU)');
});

test('the profile flags replaced by the recommendation leave out those pinned to the same value', () => {
  const profile = { ngl: 'all' as const, dev: ['CUDA0', 'CUDA1'], ctk: 'f8_e4m3' as const, ctv: 'f8_e4m3' as const };
  expect(replacedProfileParams(profile, {})).toEqual(profile);
  expect(replacedProfileParams(profile, { ctk: 'f8_e4m3', ctv: 'f8_e4m3', dev: ['CUDA0'] })).toEqual({
    ngl: 'all',
    dev: ['CUDA0', 'CUDA1'],
  });
  expect(replacedProfileParams(profile, profile)).toEqual({});
});

test('the MoE cache is left to the server until it is switched, and again for another model (#213)', () => {
  vi.useFakeTimers();
  expect(useTuning.getState().moeCache).toBeNull();
  useTuning.getState().setModel('/m/a.gguf');
  useTuning.getState().setMoeCache(false);
  useTuning.getState().setModel('/m/a.gguf', '/m/mmproj.gguf');
  expect(useTuning.getState().moeCache).toBe(false);
  useTuning.getState().setModel('/m/b.gguf');
  expect(useTuning.getState().moeCache).toBeNull();
  vi.clearAllTimers();
});

test('a sweep carries the typed server flags, llama-bench flags and variables (#175)', () => {
  const state = {
    ...useTuning.getState(),
    run: { name: 'night', p: 512, n: 128, r: 3 },
    serverArgs: ['--jinja'],
    benchArgs: ['--numa', 'distribute'],
    env: { A: '1' },
  };
  expect(sweepSpecOf(state, '/m/a.gguf')).toMatchObject({
    name: 'night',
    modelPath: '/m/a.gguf',
    serverArgs: ['--jinja'],
    benchArgs: ['--numa', 'distribute'],
    env: { A: '1' },
  });
});

test('the flags of a profile made with the MoE cache do not stay beside -ncmoe (#213)', () => {
  const flags = ['--jinja', '-cmoe', '--cpu_moe', '--moe-cache-fit', '--moe-cache-mib', '4096'];
  expect(splitMoePlacement(flags)).toEqual({
    args: ['--jinja'],
    dropped: ['-cmoe', '--cpu-moe', '--moe-cache-fit', '--moe-cache-mib'],
  });
  const state = { ...useTuning.getState(), serverArgs: ['--jinja', '-cmoe', '--moe-cache-fit'] };
  expect(sweepSpecOf({ ...state, space: { ncmoe: [20, 24] } }, '/m/a.gguf').serverArgs).toEqual(['--jinja']);
  expect(sweepSpecOf({ ...state, base: { ncmoe: 20 } }, '/m/a.gguf').serverArgs).toEqual(['--jinja']);
  // Nothing else places the experts: the flags typed are kept.
  expect(sweepSpecOf(state, '/m/a.gguf').serverArgs).toEqual(state.serverArgs);
});

test('a field keeps its last valid value while its text does not parse or holds a refused flag (#175)', () => {
  // The plan is requested on a timer
  vi.useFakeTimers();
  const { setText } = useTuning.getState();
  setText('env', 'A=1');
  setText('env', 'A=1\nNOPE');
  setText('benchArgs', '--numa distribute');
  setText('benchArgs', '--numa distribute --threads 8');
  setText('serverArgs', '--jinja "x');
  const state = useTuning.getState();
  expect(state.env).toEqual({ A: '1' });
  expect(state.benchArgs).toEqual(['--numa', 'distribute']);
  expect(state.serverArgs).toEqual([]);
  expect(state.texts).toEqual({
    serverArgs: '--jinja "x',
    benchArgs: '--numa distribute --threads 8',
    env: 'A=1\nNOPE',
    specType: '',
  });
  expect(invalidTexts(state.texts)).toEqual(['serverArgs', 'benchArgs', 'env']);
});

test('a text that parses is not invalid, as typed (a trailing space, an empty line) (#175)', () => {
  expect(invalidTexts({ serverArgs: '--jinja ', benchArgs: '', env: 'A=1\n', specType: '' })).toEqual([]);
});

test('no sweep is launched while a field of the Model card has an error (#175)', async () => {
  // The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
  const fetched = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 500 })));
  vi.stubGlobal('fetch', fetched);
  useTuning.setState({
    modelPath: '/m/a.gguf',
    env: { A: '1' },
    texts: { serverArgs: '', benchArgs: '', env: 'A=1\nCUDA_VISIBLE_DEVICES', specType: '' },
  });
  await expect(useTuning.getState().launch()).resolves.toBe('error');
  expect(fetched).not.toHaveBeenCalled();
});

/** The requests the store makes on a fake server answering 500, with their bodies. */
function recordRequests() {
  // The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
  const seen: Array<{ path: string; body: unknown }> = [];
  const fetched = vi.fn<typeof fetch>(async (input, init) => {
    const body = init?.body ? await new Response(init.body).text() : '';
    seen.push({
      path: new URL(input instanceof Request ? input.url : input).pathname,
      body: body ? JSON.parse(body) : null,
    });
    return new Response('{}', { status: 500 });
  });
  vi.stubGlobal('fetch', fetched);
  return { seen, fetched };
}

test('a sweep and its estimate carry the draft model (#174)', async () => {
  const state = { ...useTuning.getState(), draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' };
  expect(sweepSpecOf(state, '/m/a.gguf')).toMatchObject({ draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' });
  // The estimate and the plan are requested on a timer
  vi.useFakeTimers();
  const { seen } = recordRequests();
  useTuning.setState({ modelPath: '/m/a.gguf' });
  useTuning.getState().setDraft('/m/mtp-a.gguf', 'mtp');
  await vi.advanceTimersByTimeAsync(1000);
  expect(seen.find((r) => r.path === '/api/tuning/estimate')?.body).toMatchObject({ draftPath: '/m/mtp-a.gguf' });
  expect(seen.find((r) => r.path === '/api/tuning/plan')?.body).toMatchObject({
    spec: { draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' },
  });
});

test('picking a draft fills an empty spec type (#174)', () => {
  vi.useFakeTimers();
  recordRequests();
  useTuning.getState().setDraft('/m/mtp-a.gguf', 'mtp');
  expect(useTuning.getState()).toMatchObject({ draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' });
  expect(useTuning.getState().texts.specType).toBe('draft-mtp');
  // A typed one is kept.
  useTuning.getState().setText('specType', 'ngram-mod');
  useTuning.getState().setDraft('/m/dflash-a.gguf', 'dflash');
  expect(useTuning.getState()).toMatchObject({ draftPath: '/m/dflash-a.gguf', specType: 'ngram-mod' });
});

test('no sweep is launched while the spec type has an error (#174)', async () => {
  vi.useFakeTimers();
  const { fetched } = recordRequests();
  useTuning.setState({ modelPath: '/m/a.gguf' });
  useTuning.getState().setText('specType', 'draft-mtp');
  useTuning.getState().setText('specType', 'draft-mtp, ngram-mod');
  expect(useTuning.getState().specType).toBe('draft-mtp');
  expect(invalidTexts(useTuning.getState().texts)).toEqual(['specType']);
  fetched.mockClear();
  await expect(useTuning.getState().launch()).resolves.toBe('error');
  expect(fetched).not.toHaveBeenCalled();
});

const estimateAt = (ctx: number): Estimate => ({
  ok: true,
  reason: null,
  preset: 'chat',
  params: { ngl: 'all' },
  layers: 48,
  ctx,
  kv: 'f16',
  moeCache: null,
  serverArgs: [],
  rows: [],
  fit: { verdict: 'fits', vram: [], ramBytes: 0, ramAvailableBytes: 0, reason: null },
  ramOverflowBytes: 0,
  diskReadBytesPerToken: 0,
  warnings: [],
});

/** A fake server whose replies wait for the test: the requests in order, each with the way to answer it. */
function holdRequests() {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
  const asked: Array<{ path: string; body: string; answer: (body: unknown) => Promise<void> }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const body = init?.body ? await new Response(init.body).text() : '';
      return await new Promise<Response>((resolve) => {
        unanswered.add(() => resolve(new Response('{}', { status: 500 })));
        asked.push({
          path: new URL(input instanceof Request ? input.url : input).pathname,
          body,
          answer: async (reply) => {
            resolve(
              new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } }),
            );
            await vi.advanceTimersByTimeAsync(1);
          },
        });
      });
    }),
  );
  const last = (path: string) => {
    const found = asked.findLast((r) => r.path === path);
    if (!found) throw new Error(`no request to ${path}`);
    return found;
  };
  return { asked, last };
}

const NO_PLAN = { items: [], excluded: 0, droppedTs: 0, estimatedSeconds: 0 };

test('the name of a sweep fits in what the server accepts, whatever the model is called (BEN-4)', () => {
  const state = { ...useTuning.getState(), preset: 'big' as const };
  const { name } = sweepSpecOf(
    state,
    '/m/Llama-4-Maverick-17B-128E-Instruct-UD-Q4_K_XL-with-a-long-suffix-of-its-own.gguf',
  );
  expect(name.length).toBeLessThanOrEqual(SWEEP_NAME_MAX);
  expect(name).toMatch(/^Llama-4-Maverick-17B-128E-Instruct.*… · 100 GB model · /);
  expect(sweepSpecOf(state, '/m/a.gguf').name).toMatch(/^a · 100 GB model · /);
});

test('the -ncmoe values stop at the number of layers of the model (BEN-16)', () => {
  expect(nearbyNcmoe(44, 48)).toEqual([36, 40, 44, 48]);
  expect(nearbyNcmoe(48, 48)).toEqual([40, 44, 48]);
  expect(nearbyNcmoe(4, 48)).toEqual([0, 4, 8, 12]);
  expect(nearbyNcmoe(0, 12)).toEqual([0, 4, 8]);
});

test('the plan is asked again when the estimate brings another context (BEN-5)', async () => {
  vi.useFakeTimers();
  const { asked, last } = holdRequests();
  useTuning.setState({ modelPath: '/m/a.gguf', estimate: estimateAt(32768) });
  useTuning.getState().setPreset('context');
  await vi.advanceTimersByTimeAsync(400);
  expect(last('/api/tuning/plan').body).toContain('"32768"');
  await last('/api/tuning/estimate').answer(estimateAt(65536));
  await vi.advanceTimersByTimeAsync(400);
  expect(last('/api/tuning/plan').body).toContain('"65536"');
  await last('/api/tuning/plan').answer(NO_PLAN);
  // The same context: the plan stands.
  const before = asked.filter((r) => r.path === '/api/tuning/plan').length;
  useTuning.getState().pin({ t: 4 });
  await vi.advanceTimersByTimeAsync(400);
  await last('/api/tuning/estimate').answer(estimateAt(65536));
  await vi.advanceTimersByTimeAsync(400);
  expect(asked.filter((r) => r.path === '/api/tuning/plan')).toHaveLength(before);
  expect(useTuning.getState()).toMatchObject({ estimating: false, planning: false });
});

test('the estimate of the previous model is not shown for the next one (BEN-13)', async () => {
  vi.useFakeTimers();
  const { last } = holdRequests();
  useTuning.getState().setModel('/m/a.gguf');
  await vi.advanceTimersByTimeAsync(400);
  const old = last('/api/tuning/estimate');
  useTuning.getState().setModel('/m/b.gguf');
  await old.answer(estimateAt(8192));
  expect(useTuning.getState().estimate).toBeNull();
  await vi.advanceTimersByTimeAsync(400);
  await last('/api/tuning/estimate').answer(estimateAt(16384));
  expect(useTuning.getState()).toMatchObject({ modelPath: '/m/b.gguf', estimate: { ctx: 16384 }, estimating: false });
});

test('leaving the profile asks for an estimate and a plan without its flags (BEN-14)', async () => {
  vi.useFakeTimers();
  const { asked } = holdRequests();
  useTuning.setState({
    modelPath: '/m/a.gguf',
    profileId: 5,
    draftPath: '/m/d.gguf',
    serverArgs: ['--jinja'],
    estimate: estimateAt(8192),
    plan: NO_PLAN,
  });
  await useTuning.getState().fromProfile(null);
  expect(useTuning.getState()).toMatchObject({ estimate: null, plan: null, modelPath: '/m/a.gguf' });
  await vi.advanceTimersByTimeAsync(400);
  expect(asked.map((r) => r.path).toSorted()).toEqual(['/api/tuning/estimate', '/api/tuning/plan']);
  expect(asked.some((r) => r.body.includes('d.gguf') || r.body.includes('--jinja'))).toBe(false);
});

test('a profile answered after another choice is dropped (BEN-15)', async () => {
  vi.useFakeTimers();
  const { last } = holdRequests();
  const asked = useTuning.getState().fromProfile(5);
  await vi.advanceTimersByTimeAsync(1);
  const late = last('/api/bench/from-profile/5');
  useTuning.getState().setModel('/m/b.gguf');
  await late.answer({
    modelPath: '/m/late.gguf',
    mmprojPath: null,
    draftPath: null,
    specType: null,
    profileId: 5,
    params: {},
    serverArgs: [],
  });
  await asked;
  expect(useTuning.getState()).toMatchObject({ modelPath: '/m/b.gguf', profileId: null });
});

const sweep = (id: number, status: Sweep['status']): Sweep => ({
  id,
  name: `sweep ${id}`,
  spec: sweepSpecOf({ ...useTuning.getState(), run: { name: 's', p: 512, n: 128, r: 1 } }, '/m/a.gguf'),
  status,
  bestRunId: null,
  best: null,
  counts: { total: 1, queued: 0, running: 0, ok: 0, failed: 0, cancelled: 0, interrupted: 0 },
  createdAt: 1,
  finishedAt: null,
});

test('the sweeps read do not undo the messages come meanwhile, nor the sweep opened last (BEN-15)', async () => {
  vi.useFakeTimers();
  const { last } = holdRequests();
  const loading = useTuning.getState().loadSweeps();
  await vi.advanceTimersByTimeAsync(1);
  receiveTuning({ type: 'sweep', payload: sweep(1, 'done') });
  receiveTuning({ type: 'sweep-progress', payload: null });
  await last('/api/sweeps').answer({
    sweeps: [sweep(1, 'running')],
    live: { sweepId: 1, runId: 1, index: 1, total: 1, stage: 'explore' },
  });
  await loading;
  expect(useTuning.getState().sweeps.map((s) => [s.id, s.status])).toEqual([[1, 'done']]);
  expect(useTuning.getState().sweepLive).toBeNull();

  const first = useTuning.getState().open(1);
  await vi.advanceTimersByTimeAsync(1);
  const second = useTuning.getState().open(2);
  await vi.advanceTimersByTimeAsync(1);
  await last('/api/sweeps/2').answer({ sweep: sweep(2, 'done'), runs: [] });
  await last('/api/sweeps/1').answer({ sweep: sweep(1, 'done'), runs: [] });
  await Promise.all([first, second]);
  expect(useTuning.getState().current?.sweep.id).toBe(2);
});
