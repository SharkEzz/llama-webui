import { afterEach, expect, test, vi } from 'vitest';
import { readFlags, useFlagsStore } from './flags';

const flag = (name: string) => ({ names: [name], help: name, section: 'common params' });
const answer = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

test('the catalog follows the binary: an error then a new build replace what was read before', async () => {
  const fetch = vi.fn<() => Promise<Response>>();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('location', new URL('http://localhost:7860/profiles'));
  const names = () => useFlagsStore.getState().catalog?.flags.map((f) => f.names[0]);

  fetch.mockReturnValueOnce(answer(503, { _tag: 'FlagsUnavailable', message: 'llama-server --help failed (x)' }));
  await readFlags();
  expect(useFlagsStore.getState()).toMatchObject({ catalog: null, error: 'llama-server --help failed (x)' });

  fetch.mockReturnValueOnce(answer(200, { flags: [flag('-c')] }));
  await readFlags();
  expect(names()).toEqual(['-c']);
  expect(useFlagsStore.getState().error).toBeUndefined();

  // The same answer keeps the same catalog: nothing is drawn again.
  const { catalog } = useFlagsStore.getState();
  fetch.mockReturnValueOnce(answer(200, { flags: [flag('-c')] }));
  await readFlags();
  expect(useFlagsStore.getState().catalog).toBe(catalog);

  // llama-webui does not answer: the catalog stays.
  fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
  await readFlags();
  expect(useFlagsStore.getState()).toMatchObject({ catalog, error: undefined });

  fetch.mockReturnValueOnce(answer(200, { flags: [flag('-c'), flag('--new')] }));
  await readFlags();
  expect(names()).toEqual(['-c', '--new']);
});
