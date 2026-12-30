import { Api, type LlamaBuildRun } from '@llama-webui/shared';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeCall } from './api';
import { makeLlamaCompileStore, unlistedText } from './llamaCompile';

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

const run = (patch: Partial<LlamaBuildRun> = {}): LlamaBuildRun => ({
  id: 1,
  version: { id: 'a'.repeat(40), tag: 'b2', number: 2, title: 'server : fix', at: 0 },
  values: {},
  jobs: 2,
  status: 'running',
  step: 'compile',
  progress: null,
  startedAt: 1000,
  finishedAt: null,
  error: null,
  buildId: null,
  ...patch,
});
const line = (seq: number) => ({ seq, text: `line ${seq}` });

/** The store on a server that gives `answer`, and the requests it got. */
const store = (answer: (route: string) => Response | Promise<Response>) => {
  const asked: string[] = [];
  const compile = makeLlamaCompileStore({
    call: makeCall(Api, (async (input: string | URL, init?: RequestInit) => {
      const route = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      asked.push(route);
      return answer(route);
    }) as typeof fetch),
  });
  const receive = {
    run: (payload: LlamaBuildRun) => compile.getState().receive({ type: 'llama-build-run', payload }),
    log: (runId: number, ...seqs: number[]) =>
      compile.getState().receive({ type: 'llama-build-log', payload: { runId, lines: seqs.map(line) } }),
  };
  const seqs = () => compile.getState().lines.map(({ seq }) => seq);
  return { compile, asked, receive, seqs };
};

test('the lines pushed during a load and those it brings are shown once each, in order', async () => {
  const { compile, receive, seqs } = store((route) => {
    if (route.endsWith('/builds')) return json(200, []);
    receive.log(1, 2, 3);
    return json(200, { run: run(), lines: [0, 1, 2].map(line) });
  });
  receive.run(run());
  await compile.getState().load();
  expect(seqs()).toEqual([0, 1, 2, 3]);
  // The last lines replayed after a reconnection.
  receive.log(1, 3, 4);
  expect(seqs()).toEqual([0, 1, 2, 3, 4]);
});

test('a reply older than a pushed state does not replace it', async () => {
  const { compile, receive } = store((route) => {
    if (route.endsWith('/builds')) return json(200, []);
    receive.run(run({ status: 'cancelled', finishedAt: 2000 }));
    return json(200, { run: run(), lines: [] });
  });
  await compile.getState().load();
  expect(compile.getState().run?.status).toBe('cancelled');
});

test('a new run starts from no line, even with the number of one from before a restart', () => {
  const { receive, seqs, compile } = store(() => json(200, []));
  receive.run(run());
  receive.log(1, 0, 1);
  receive.run(run({ startedAt: 5000 }));
  expect(seqs()).toEqual([]);
  receive.log(1, 0);
  receive.log(7, 1);
  expect(seqs()).toEqual([0]);
  expect(compile.getState().run?.startedAt).toBe(5000);
});

test('the end of a run is announced once and reloads the builds; an old one is not', async () => {
  const shown = vi.spyOn(toast, 'success').mockReturnValue(1);
  const { receive, asked, compile } = store(() => json(200, []));
  const done = run({ status: 'done', step: 'check', finishedAt: 2000, buildId: 'b2-20260101-000000' });
  receive.run(done);
  expect(shown).not.toHaveBeenCalled();
  receive.run(run({ id: 2 }));
  receive.run({ ...done, id: 2 });
  receive.run({ ...done, id: 2 });
  expect(shown).toHaveBeenCalledTimes(1);
  expect(shown.mock.calls[0]?.[0]).toBe('llama.cpp b2 is ready');
  await vi.waitFor(() => expect(compile.getState().builds).toEqual([]));
  expect(asked).toEqual(['GET /api/llama-build/builds']);
});

test('a build whose GPUs could not be listed is announced with a warning', () => {
  const success = vi.spyOn(toast, 'success').mockReturnValue(1);
  const warning = vi.spyOn(toast, 'warning').mockReturnValue(1);
  const { receive } = store(() => json(200, []));
  receive.run(run());
  receive.run(run({ status: 'done', buildId: 'b2-20260101-000000', devicesError: 'killed by SIGSEGV' }));
  expect(success).not.toHaveBeenCalled();
  const [title, options] = warning.mock.calls[0] ?? [];
  expect([title, options?.description]).toEqual(['llama.cpp b2 is ready', unlistedText('killed by SIGSEGV')]);
});

test('a refused start is shown and can be asked again', async () => {
  const shown = vi.spyOn(toast, 'error').mockReturnValue(1);
  const { compile } = store(() => json(409, { _tag: 'BenchRunning', message: 'A benchmark is running' }));
  await compile.getState().start({ to: null, values: {}, jobs: null });
  expect(shown).toHaveBeenCalledWith('A benchmark is running');
  expect(compile.getState()).toMatchObject({ working: null, run: null });
});
