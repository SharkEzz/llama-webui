import { Api, DEFAULT_SETTINGS } from '@llama-webui/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeCall } from './api';
import { gpuShown, makeSettingsStore, type SettingsPatch } from './settings';

// The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
beforeEach(() => {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A store on a server that merges each patch as the real one does, and the bodies it received. */
const onServer = (refuse: (body: string) => boolean = () => false) => {
  let saved = { ...DEFAULT_SETTINGS };
  const bodies: string[] = [];
  const store = makeSettingsStore({
    call: makeCall(Api, async (input, init) => {
      const request = new Request(input, init);
      const body = await request.text();
      if (request.method === 'PATCH') {
        bodies.push(body);
        if (refuse(body)) throw new TypeError('fetch failed');
        const patch = (await new Response(body).json()) as SettingsPatch;
        saved = { ...saved, ...patch, collectors: { ...saved.collectors, ...patch.collectors } };
      }
      return Response.json(saved);
    }),
  });
  return { store, bodies };
};

test('two quick changes are both kept', async () => {
  const { store, bodies } = onServer();
  await store.getState().load();
  const { patch } = store.getState();
  await Promise.all([patch({ collectors: { nvml: false } }), patch({ collectors: { disk: false } })]);
  expect(store.getState().settings?.collectors).toEqual({ nvml: false, system: true, disk: false });
  expect(bodies).toEqual(['{"collectors":{"nvml":false}}', '{"collectors":{"disk":false}}']);
});

test('two GPUs hidden quickly are both hidden, one hidden twice is listed once', async () => {
  const { store } = onServer();
  const { patch } = store.getState();
  await Promise.all([patch(gpuShown('a', false)), patch(gpuShown('b', false)), patch(gpuShown('b', false))]);
  expect(store.getState().settings?.hiddenGpus).toEqual(['a', 'b']);
  await patch(gpuShown('a', true));
  expect(store.getState().settings?.hiddenGpus).toEqual(['b']);
});

test('a change that fails rejects, and the next one still goes', async () => {
  const { store } = onServer((body) => body.includes('8081'));
  const { patch } = store.getState();
  const [failed] = await Promise.allSettled([patch({ port: 8081 }), patch({ port: 8082 })]);
  expect(failed.status).toBe('rejected');
  expect(store.getState().settings?.port).toBe(8082);
});
