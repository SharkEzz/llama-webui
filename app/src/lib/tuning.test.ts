import { type BenchDevice, type Estimate, type TuningHardware, withCtx } from '@llama-webui/shared';
import { afterEach, expect, test, vi } from 'vitest';
import { invalidTexts, otSuggestions, replacedProfileParams, sweepSpecOf, useTuning } from './tuning';

afterEach(() => {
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

test('the profile flags replaced by the recommendation leave out those pinned to the same value', () => {
  const profile = { ngl: 'all' as const, dev: ['CUDA0', 'CUDA1'], ctk: 'f8_e4m3' as const, ctv: 'f8_e4m3' as const };
  expect(replacedProfileParams(profile, {})).toEqual(profile);
  expect(replacedProfileParams(profile, { ctk: 'f8_e4m3', ctv: 'f8_e4m3', dev: ['CUDA0'] })).toEqual({
    ngl: 'all',
    dev: ['CUDA0', 'CUDA1'],
  });
  expect(replacedProfileParams(profile, profile)).toEqual({});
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

test('a sweep without a name is named after its model, its preset and the date (#176)', () => {
  const state = { ...useTuning.getState(), run: { name: '  ', p: 512, n: 128, r: 3 } };
  expect(sweepSpecOf(state, '/m/a.gguf', { presetName: 'Responsive chat' }).name).toMatch(/^a · Responsive chat · \S/);
  // A plan does not read the name: any valid one
  expect(sweepSpecOf(state, '/m/a.gguf').name).toBe('a');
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
  await expect(useTuning.getState().launch({ presetName: 'Responsive chat' })).resolves.toBe('error');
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
  expect(sweepSpecOf(state, '/m/a.gguf')).toMatchObject({
    draftPath: '/m/mtp-a.gguf',
    specType: 'draft-mtp',
  });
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
  await expect(useTuning.getState().launch({ presetName: 'Responsive chat' })).resolves.toBe('error');
  expect(fetched).not.toHaveBeenCalled();
});

const ESTIMATE: Estimate = {
  ok: true,
  reason: null,
  preset: 'agent',
  params: { ngl: 'all', ncmoe: 8, dev: ['CUDA0'] },
  ctx: 16384,
  kv: 'q8_0',
  serverArgs: [],
  rows: [],
  fit: { verdict: 'fits', vram: [], ramBytes: 0, ramAvailableBytes: 0, reason: null },
  ramOverflowBytes: 0,
  diskReadBytesPerToken: 0,
  warnings: [],
  space: { ncmoe: [0, 4, 8, 12, 16] },
  emits: { pins: {}, flags: [], env: {} },
};
const HW: TuningHardware = {
  devices: [dev('CUDA0', 'NVIDIA GeForce RTX 4090', 24000)],
  devicesError: null,
  cpu: { model: 'cpu', physicalCores: 8, logicalThreads: 16, flags: [], numaNodes: 1 },
  ramTotalBytes: 0,
  ramAvailableBytes: 0,
};

test('“Start from the recommendation” takes the search space of the estimate', () => {
  vi.useFakeTimers();
  useTuning.setState({ estimate: { ...ESTIMATE, space: { ub: [512, 2048] } }, hardware: HW });
  useTuning.getState().suggestSpace();
  expect(useTuning.getState().space).toEqual({ ub: [512, 2048] });
  expect(useTuning.getState().base).toEqual(ESTIMATE.params);
});

const namesOf = (f: string) => (f === '-np' || f === '--parallel' ? ['-np', '--parallel'] : [f]);

test("a sweep's spec carries the preset's flags and variables as the user chose them (#176)", () => {
  const estimate = {
    ...ESTIMATE,
    ctx: 8192,
    emits: {
      pins: {},
      flags: [
        { flag: '--jinja', value: null },
        { flag: '--parallel', value: '4' },
      ],
      env: { A: 'preset', B: 'preset' },
    },
  };
  useTuning.setState({ estimate, serverArgs: ['-np', '2'], env: { B: 'page' }, preset: 'coding-agent' });
  const spec = sweepSpecOf(useTuning.getState(), '/m/a.gguf', { namesOf });
  // `withCtx` adds the estimate's context where it does today
  expect(spec.serverArgs).toEqual(withCtx(['--jinja', '-np', '2'], 8192));
  expect(spec.env).toEqual({ A: 'preset', B: 'page' });
  expect(spec.preset).toBe('coding-agent');
  vi.useFakeTimers();
  recordRequests();
  useTuning.getState().chooseEmit('flag', '--jinja', 'leave-out');
  expect(sweepSpecOf(useTuning.getState(), '/m/a.gguf', { namesOf }).serverArgs).toEqual(withCtx(['-np', '2'], 8192));
});

test('choices survive a new estimate and are cleared by another preset (#176)', () => {
  vi.useFakeTimers();
  recordRequests();
  useTuning.getState().chooseEmit('env', 'A', 'leave-out');
  useTuning.setState({ estimate: { ...ESTIMATE, emits: { pins: {}, flags: [], env: { A: 'other value' } } } });
  expect(useTuning.getState().emitChoices.env).toEqual({ A: 'leave-out' });
  useTuning.getState().chooseEmit('env', 'A', null);
  expect(useTuning.getState().emitChoices.env).toEqual({});
  useTuning.getState().chooseEmit('flag', '--jinja', 'force');
  useTuning.getState().setPreset('chat');
  expect(useTuning.getState().emitChoices).toEqual({ flags: {}, env: {} });
});

test('a preset that is gone gives way to chat, one that is there stays (#176)', () => {
  vi.useFakeTimers();
  recordRequests();
  useTuning.setState({ preset: 'mine' });
  useTuning.getState().presetGone(['chat', 'mine']);
  expect(useTuning.getState().preset).toBe('mine');
  useTuning.getState().presetGone(['chat']);
  expect(useTuning.getState().preset).toBe('chat');
});
