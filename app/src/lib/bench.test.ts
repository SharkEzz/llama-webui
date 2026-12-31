import { Api, type BenchLive, type BenchRun, BenchSpec } from '@llama-webui/shared';
import { Schema } from 'effect';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeCall } from './api';
import { EMPTY_FORM, formFromSpec, makeBenchStore, specFromForm } from './bench';

// The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
beforeEach(() => {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a -ts without -dev survives the form', () => {
  const form = formFromSpec({
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    params: { ts: [57, 50] },
    serverArgs: [],
  });
  const built = specFromForm(form);
  expect('spec' in built && built.spec.params).toEqual({ ts: [57, 50] });
});

test('several -ot rules, separated by commas or line breaks, go to the spec and come back one per line (#271)', () => {
  const built = specFromForm({ ...EMPTY_FORM, modelPath: '/m/a.gguf', ot: 'a=CUDA0, b=CPU\nc=CPU' });
  if (!('spec' in built)) throw new Error('expected a spec');
  const spec = Schema.decodeUnknownSync(BenchSpec)(built.spec);
  expect(spec.params.ot).toEqual(['a=CUDA0', 'b=CPU', 'c=CPU']);
  expect(formFromSpec(spec).ot).toBe('a=CUDA0\nb=CPU\nc=CPU');
});

test('the llama-bench flags and the variables go to the spec and come back from a run (#175)', () => {
  const form = { ...EMPTY_FORM, modelPath: '/m/a.gguf', benchArgs: '--numa distribute\n--prio 2', env: 'A=1\nB=x=y' };
  const built = specFromForm(form);
  if (!('spec' in built)) throw new Error('expected a spec');
  expect(built.spec.benchArgs).toEqual(['--numa', 'distribute', '--prio', '2']);
  expect(built.spec.env).toEqual({ A: '1', B: 'x=y' });
  const spec = Schema.decodeUnknownSync(BenchSpec)(built.spec);
  expect(formFromSpec(spec)).toMatchObject({ benchArgs: '--numa distribute --prio 2', env: 'A=1\nB=x=y' });
});

test('a variable without = or with a bad name is an error on its field and no spec (#175)', () => {
  expect(specFromForm({ ...EMPTY_FORM, env: 'NOPE' })).toEqual({ field: 'env', error: 'line 1: expected KEY=value' });
  expect(specFromForm({ ...EMPTY_FORM, env: 'A-B=1' })).toEqual({
    field: 'env',
    error: 'line 1: invalid variable name “A-B”',
  });
});

test('unbalanced quotes in the llama-bench flags are an error on their field (#175)', () => {
  expect(specFromForm({ ...EMPTY_FORM, benchArgs: '--numa "x' })).toMatchObject({ field: 'benchArgs' });
});

test('a run carries its draft model and spec type (#174)', () => {
  const form = {
    ...EMPTY_FORM,
    kind: 'server' as const,
    modelPath: '/m/a.gguf',
    draftPath: ' /m/mtp-a.gguf ',
    specType: 'draft-mtp ',
  };
  const built = specFromForm(form);
  if (!('spec' in built)) throw new Error('expected a spec');
  expect(built.spec).toMatchObject({ draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' });
  const spec = Schema.decodeUnknownSync(BenchSpec)(built.spec);
  expect(formFromSpec(spec)).toMatchObject({ draftPath: '/m/mtp-a.gguf', specType: 'draft-mtp' });
  const none = specFromForm({ ...EMPTY_FORM, modelPath: '/m/a.gguf', draftPath: ' ', specType: '' });
  expect('spec' in none && none.spec).toMatchObject({ draftPath: null, specType: null });
});

test("a llama-bench run keeps the profile's projector", () => {
  const form = formFromSpec({
    kind: 'bench',
    modelPath: '/m/a.gguf',
    mmprojPath: '/m/mmproj.gguf',
    profileId: null,
    params: {},
    serverArgs: [],
  });
  const built = specFromForm(form);
  expect('spec' in built && built.spec.mmprojPath).toBe('/m/mmproj.gguf');
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const run = (r: Partial<BenchRun> & Pick<BenchRun, 'id'>): BenchRun => ({
  kind: 'bench',
  status: 'running',
  spec: {
    kind: 'bench',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    draftPath: null,
    specType: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    env: {},
    benchArgs: [],
    params: {},
    serverArgs: [],
  },
  command: 'llama-bench -m /m/a.gguf',
  hardware: { cpu: '', gpus: [], build: null },
  pp: null,
  tg: null,
  draftAcceptPct: null,
  vramPeak: [],
  error: null,
  durationMs: null,
  diskReadPeakBps: null,
  sweepId: null,
  sweepLabel: null,
  fit: null,
  createdAt: 1,
  ...r,
});

const live = (l: Partial<BenchLive> & Pick<BenchLive, 'runId'>): BenchLive => ({
  kind: 'bench',
  phase: 'loading',
  step: null,
  startedAt: 1,
  lines: [],
  ...l,
});

/** The store on a fake server: `routes` answers `METHOD /path` (in order when a list), `seen` records each request. */
function server(routes: Record<string, () => Response>) {
  const seen: Array<{ route: string; query: string; body: string }> = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = `${init?.method ?? 'GET'} ${url.pathname}`;
    seen.push({ route, query: url.search, body: init?.body ? await new Response(init.body).text() : '' });
    const answer = routes[route];
    return answer ? answer() : json(404, { _tag: 'RouteNotFound', message: 'Unknown route' });
  }) as typeof fetch;
  const store = makeBenchStore({ call: makeCall(Api, fetchImpl) });
  return { store, seen };
}

/** A form ready to run: a model, the defaults. */
const ready = { ...EMPTY_FORM, modelPath: '/m/a.gguf' };

test('run posts the spec and stopServer and adds the run', async () => {
  const { store, seen } = server({ 'POST /api/bench/run': () => json(202, run({ id: 7 })) });
  store.getState().setForm(ready);

  await expect(store.getState().launch(true)).resolves.toBe('ok');
  expect(seen.map((s) => s.route)).toEqual(['POST /api/bench/run']);
  expect(JSON.parse(seen[0]?.body ?? '')).toEqual({
    spec: {
      kind: 'bench',
      modelPath: '/m/a.gguf',
      mmprojPath: null,
      draftPath: null,
      specType: null,
      profileId: null,
      params: {},
      serverArgs: [],
      p: 512,
      n: 128,
      r: 3,
      env: {},
      benchArgs: [],
    },
    stopServer: true,
  });
  expect(store.getState().runs.map((r) => r.id)).toEqual([7]);
  expect(store.getState().launching).toBe(false);
});

test('a spec the schema refuses is shown on its field and nothing is sent', async () => {
  const { store, seen } = server({});
  store.getState().setForm({ ...ready, ngl: 'lots', r: '0' });

  await expect(store.getState().launch()).resolves.toBe('error');
  expect(seen).toEqual([]);
  expect(Object.keys(store.getState().errors).toSorted()).toEqual(['ngl', 'r']);
});

test('a bench-run, bench-progress or bench-deleted message updates the store', () => {
  const { store } = server({});
  const { receive } = store.getState();

  receive({ type: 'bench-run', payload: run({ id: 1 }) });
  receive({ type: 'bench-run', payload: run({ id: 2 }) });
  expect(store.getState().runs.map((r) => r.id)).toEqual([2, 1]);
  receive({ type: 'bench-run', payload: run({ id: 1, status: 'ok' }) });
  expect(store.getState().runs.map((r) => [r.id, r.status])).toEqual([
    [2, 'running'],
    [1, 'ok'],
  ]);
  // A sweep item is not listed while the history shows the one-off runs only.
  receive({ type: 'bench-run', payload: run({ id: 3, sweepId: 9 }) });
  expect(store.getState().runs.map((r) => r.id)).toEqual([2, 1]);

  receive({ type: 'bench-progress', payload: live({ runId: 2, phase: 'prompt' }) });
  expect(store.getState().live).toEqual(live({ runId: 2, phase: 'prompt' }));
  receive({ type: 'bench-progress', payload: null });
  expect(store.getState().live).toBeNull();

  store.getState().toggle(1);
  receive({ type: 'bench-deleted', payload: { ids: [1] } });
  expect(store.getState().runs.map((r) => r.id)).toEqual([2]);
  expect(store.getState().selected).toEqual([]);
});

test('a ServerRunning refusal is told by its tag and offers to stop the server', async () => {
  const error = vi.spyOn(toast, 'error').mockImplementation(() => 0);
  const answers = [
    json(409, {
      _tag: 'ServerRunning',
      message: 'llama-server is running (profile p): it will be stopped during the benchmark, then restarted',
    }),
    json(202, run({ id: 4 })),
  ];
  const { store, seen } = server({ 'POST /api/bench/run': () => answers.shift() ?? json(500, {}) });
  store.getState().setForm(ready);

  await expect(store.getState().launch()).resolves.toBe('confirm');
  expect(error).not.toHaveBeenCalled();
  await expect(store.getState().launch(true)).resolves.toBe('ok');
  const sent = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ stopServer: Schema.Boolean })));
  expect(seen.map((s) => sent(s.body).stopServer)).toEqual([false, true]);

  // Another refusal of the same status is an error, told by its message.
  const busy = server({
    'POST /api/bench/run': () => json(409, { _tag: 'BenchRunning', message: 'A benchmark is running' }),
  });
  busy.store.getState().setForm(ready);
  await expect(busy.store.getState().launch()).resolves.toBe('error');
  expect(error).toHaveBeenCalledWith('A benchmark is running');
});

test('deleteFailed sends failed=1', async () => {
  vi.spyOn(toast, 'success').mockImplementation(() => 0);
  const { store, seen } = server({
    'DELETE /api/bench/runs': () => json(200, { deleted: 2 }),
    'GET /api/bench/runs': () => json(200, { runs: [], live: null }),
  });

  await store.getState().removeFailed();
  expect(seen.map((s) => `${s.route}${s.query}`)).toEqual([
    'DELETE /api/bench/runs?failed=1',
    'GET /api/bench/runs?sweep=none&limit=500',
  ]);
  expect(toast.success).toHaveBeenCalledWith('2 runs deleted');
});

/** A reply sent when the test says so. */
function held() {
  let send: (r: Response) => void = () => {};
  const reply = new Promise<Response>((resolve) => {
    send = resolve;
  });
  return { reply, send: (body: unknown) => send(json(200, body)) };
}

/** The store on a server whose replies come one by one, in the order of the requests, when the test sends them. */
function heldServer(count: number) {
  const replies = Array.from({ length: count }, held);
  let next = 0;
  const fetchImpl = (() => replies[next++]?.reply ?? Promise.reject(new Error('one request too many'))) as typeof fetch;
  return { store: makeBenchStore({ call: makeCall(Api, fetchImpl) }), replies };
}

test('a run that ended while the list was read stays ended (BEN-15)', async () => {
  const { store, replies } = heldServer(1);
  const loading = store.getState().load();
  const { receive } = store.getState();
  receive({ type: 'bench-run', payload: run({ id: 1, status: 'ok' }) });
  receive({ type: 'bench-run', payload: run({ id: 3 }) });
  receive({ type: 'bench-run', payload: run({ id: 4, sweepId: 9 }) });
  receive({ type: 'bench-deleted', payload: { ids: [2] } });
  receive({ type: 'bench-progress', payload: null });
  replies[0]?.send({ runs: [run({ id: 2 }), run({ id: 1 })], live: live({ runId: 1 }) });
  await loading;
  expect(store.getState().runs.map((r) => [r.id, r.status])).toEqual([
    [3, 'running'],
    [1, 'ok'],
  ]);
  expect(store.getState().live).toBeNull();
});

test('the runs of the filter chosen last are shown, whichever answer comes last (BEN-15)', async () => {
  const { store, replies } = heldServer(2);
  store.getState().setFilters({ sweeps: 'all' });
  store.getState().setFilters({ sweeps: 'none' });
  replies[1]?.send({ runs: [run({ id: 1 })], live: null });
  await vi.waitFor(() => expect(store.getState().loaded).toBe(true));
  replies[0]?.send({ runs: [run({ id: 2, sweepId: 9 }), run({ id: 1 })], live: null });
  await replies[0]?.reply;
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(store.getState().runs.map((r) => r.id)).toEqual([1]);
});

test('a run to repeat is not replaced by the profile asked before it (BEN-15)', async () => {
  const { store, replies } = heldServer(1);
  const asked = store.getState().fromProfile(5);
  store.getState().rerun(run({ id: 1 }));
  replies[0]?.send({
    modelPath: '/m/late.gguf',
    mmprojPath: null,
    draftPath: null,
    specType: null,
    profileId: 5,
    params: {},
    serverArgs: [],
  });
  await asked;
  expect(store.getState().form.modelPath).toBe('/m/a.gguf');
});

test('a run to reveal clears the filters and takes the place of the oldest of a full selection', async () => {
  const runs = [1, 2, 3, 4, 5, 6].map((id) => run({ id, status: 'ok' }));
  const { store, seen } = server({ 'GET /api/bench/runs': () => json(200, { runs, live: null }) });
  store.getState().setFilters({ kind: 'server', status: 'failed' });
  for (const id of [1, 2, 3, 4]) store.getState().toggle(id);
  await store.getState().load();

  await expect(store.getState().reveal(5)).resolves.toBe('shown');
  expect(store.getState().selected).toEqual([2, 3, 4, 5]);
  expect(store.getState().filters).toEqual({ kind: 'all', model: 'all', status: 'all', sweeps: 'all' });
  await expect(store.getState().reveal(5)).resolves.toBe('shown');
  await expect(store.getState().reveal(99)).resolves.toBe('missing');
  expect(store.getState().selected).toEqual([2, 3, 4, 5]);
  expect(seen.every((s) => s.route === 'GET /api/bench/runs')).toBe(true);
});

test('of two runs to reveal at once, the last one is shown, without reading again and again', async () => {
  const runs = [run({ id: 1, status: 'ok' }), run({ id: 2, status: 'ok' })];
  const { store, seen } = server({ 'GET /api/bench/runs': () => json(200, { runs, live: null }) });
  const outcomes = await Promise.all([store.getState().reveal(1), store.getState().reveal(2)]);
  expect(outcomes).toEqual(['replaced', 'shown']);
  expect(store.getState().selected).toEqual([2]);
  expect(seen).toHaveLength(2);
});
