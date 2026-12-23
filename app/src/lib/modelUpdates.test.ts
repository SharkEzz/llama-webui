import { Api, type ModelEntry, type ModelUpdate, type ModelUpdates } from '@llama-webui/shared';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeCall } from './api';
import { makeModelUpdatesStore, outdatedPaths } from './modelUpdates';

// The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
beforeEach(() => {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const update = (path: string, status: ModelUpdate['status']): ModelUpdate => ({
  path,
  repo: 'o/r',
  url: 'https://huggingface.co/o/r',
  status,
  revision: null,
  latest: null,
  since: 1,
  downloadBytes: 0,
  restart: false,
  error: null,
});
const entry = (path: string): ModelEntry => ({
  ok: false,
  path,
  relPath: path,
  files: [path],
  fileBytes: 1,
  error: '',
});
const reply = (...models: ReadonlyArray<ModelUpdate>): ModelUpdates => ({ checkedAt: 5, models });

const store = (answer: (route: string) => Response | Promise<Response>) =>
  makeModelUpdatesStore({
    call: makeCall(Api, (async (input: string | URL, init?: RequestInit) =>
      answer(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)) as typeof fetch),
  });

test('a load that ends after a newer check does not undo it', async () => {
  const slow = Promise.withResolvers<Response>();
  const updates = store((route) =>
    route === 'GET /api/models/updates' ? slow.promise : json(200, reply(update('/a', 'outdated'))),
  );
  const loading = updates.getState().load();
  await updates.getState().check();
  slow.resolve(json(200, reply(update('/a', 'current'))));
  await loading;
  expect(updates.getState().updates?.models[0]?.status).toBe('outdated');
  expect(updates.getState().checking).toBe(false);
});

test('a failed load is silent, a failed check is shown', async () => {
  const shown = vi.spyOn(toast, 'error').mockReturnValue(1);
  const updates = store(() => json(500, {}));
  await updates.getState().load();
  expect(shown).not.toHaveBeenCalled();
  await updates.getState().check();
  expect(shown).toHaveBeenCalledTimes(1);
  expect(updates.getState()).toMatchObject({ updates: null, checking: false });
});

test('verify replaces the model it is about, and no other', async () => {
  const updates = store((route) =>
    route === 'POST /api/models/verify'
      ? json(200, update('/a', 'current'))
      : json(200, reply(update('/a', 'unverified'), update('/b', 'unverified'))),
  );
  await updates.getState().load();
  await updates.getState().verify('/a');
  expect(updates.getState().updates?.models.map((m) => [m.path, m.status])).toEqual([
    ['/a', 'current'],
    ['/b', 'unverified'],
  ]);
});

test('the outdated models are counted among the listed ones only', () => {
  const listed = [entry('/a'), entry('/b')];
  const all = reply(update('/a', 'outdated'), update('/b', 'current'), update('/deleted', 'outdated'));
  expect([...outdatedPaths(listed, all)]).toEqual(['/a']);
  expect(outdatedPaths(listed, null).size).toBe(0);
});
