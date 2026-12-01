import type { Estimate } from '@llama-webui/shared';
import { afterEach, expect, test, vi } from 'vitest';
import { useBench } from '@/lib/bench';
import { useTuning } from '@/lib/tuning';
import { benchFromEstimate, profileFromEstimate } from './actions';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useTuning.setState(useTuning.getInitialState());
  useBench.setState(useBench.getInitialState());
});

const namesOf = (f: string) => (f === '-np' || f === '--parallel' ? ['-np', '--parallel'] : [f]);

const ESTIMATE: Estimate = {
  ok: true,
  reason: null,
  preset: 'coding-agent',
  params: { ngl: 'all' },
  ctx: 8192,
  kv: 'q8_0',
  serverArgs: ['-ngl', '999', '-c', '8192'],
  rows: [],
  fit: { verdict: 'fits', vram: [], ramBytes: 0, ramAvailableBytes: 0, reason: null },
  ramOverflowBytes: 0,
  diskReadBytesPerToken: 0,
  warnings: [],
  space: {},
  emits: {
    pins: {},
    flags: [
      { flag: '--jinja', value: null },
      { flag: '--parallel', value: '4' },
    ],
    env: { A: 'preset', B: 'preset' },
  },
};

test("a created profile takes the preset's flags and variables as the user chose them, and the preset's name (#176)", async () => {
  // The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
  const bodies: Array<unknown> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_input, init) => {
      bodies.push(JSON.parse(await new Response(init?.body).text()));
      return new Response('{}', { status: 500 });
    }),
  );
  // A choice requests the plan on a timer
  vi.useFakeTimers();
  useTuning.setState({ modelPath: '/m/a.gguf', serverArgs: ['-np', '2'], env: { B: 'page' } });
  useTuning.getState().chooseEmit('env', 'A', 'leave-out');
  await profileFromEstimate(ESTIMATE, { presetName: 'Coding agent', namesOf });
  expect(bodies[0]).toMatchObject({
    name: 'a — Coding agent',
    args: ['-ngl', '999', '-c', '8192', '--jinja', '-np', '2'],
    env: { B: 'page' },
  });
});

test("the Benchmark page gets the preset's flags and variables as the user chose them (#176)", () => {
  vi.useFakeTimers();
  useTuning.setState({ modelPath: '/m/a.gguf', serverArgs: ['-np', '2'], env: { B: 'page' } });
  useTuning.getState().chooseEmit('flag', '--parallel', 'force');
  benchFromEstimate(ESTIMATE, namesOf);
  const { form } = useBench.getState();
  expect(form.serverArgs).toBe('-c 8192 --jinja --parallel 4');
  expect(form.env).toBe('A=preset\nB=page');
});
