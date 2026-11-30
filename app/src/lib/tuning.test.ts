import type { BenchDevice } from '@llama-webui/shared';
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
  });
  expect(invalidTexts(state.texts)).toEqual(['serverArgs', 'benchArgs', 'env']);
});

test('a text that parses is not invalid, as typed (a trailing space, an empty line) (#175)', () => {
  expect(invalidTexts({ serverArgs: '--jinja ', benchArgs: '', env: 'A=1\n' })).toEqual([]);
});

test('no sweep is launched while a field of the Model card has an error (#175)', async () => {
  // The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
  const fetched = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 500 })));
  vi.stubGlobal('fetch', fetched);
  useTuning.setState({
    modelPath: '/m/a.gguf',
    env: { A: '1' },
    texts: { serverArgs: '', benchArgs: '', env: 'A=1\nCUDA_VISIBLE_DEVICES' },
  });
  await expect(useTuning.getState().launch()).resolves.toBe('error');
  expect(fetched).not.toHaveBeenCalled();
});
