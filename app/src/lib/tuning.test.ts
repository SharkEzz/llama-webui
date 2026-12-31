import type { BenchDevice } from '@llama-webui/shared';
import { afterEach, expect, test, vi } from 'vitest';
import {
  invalidTexts,
  otSuggestions,
  parseOverrides,
  replacedProfileParams,
  sweepSpecOf,
  useTuning,
  splitMoePlacement,
} from './tuning';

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
