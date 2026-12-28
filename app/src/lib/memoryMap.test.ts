import { Api, type MemoryMap, type ServerState } from '@llama-webui/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { create } from 'zustand';
import { makeCall } from './api';
import { makeMemoryMap } from './memoryMap';
import type { WsStatus } from './ws';

// The browser resolves the client's relative URLs against the page; Vitest's node environment has no page.
beforeEach(() => {
  vi.stubGlobal('location', new URL('http://llama-webui.test/'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const map = (model: string): MemoryMap => ({
  model,
  layers: 1,
  source: 'computed',
  estimated: false,
  devices: [],
  steps: [],
});

/** The store on a fake server that answers `replies` in turn, then the last one again. */
function setup(status: WsStatus, ...replies: (() => Response | Promise<Response>)[]) {
  let reads = 0;
  const fetchImpl = ((input: string | URL) => {
    const url = new URL(String(input));
    const reply = url.pathname === '/api/memory-map' ? replies[Math.min(reads++, replies.length - 1)] : undefined;
    return Promise.resolve(reply?.() ?? json(404, { _tag: 'RouteNotFound', message: 'Unknown route' }));
  }) as typeof fetch;
  const ws = create<{ status: WsStatus }>()(() => ({ status }));
  return { memory: makeMemoryMap({ call: makeCall(Api, fetchImpl), ws }), ws, reads: () => reads };
}

/** Lets the requests in flight answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const READY = { kind: 'ready', pid: 12 } as ServerState;

test('the map is read when the channel opens and on each reconnect, until the page leaves', async () => {
  const { memory, ws, reads } = setup('connecting', () => json(200, map('a')));
  const stop = memory.watch();
  await settle();
  expect(reads()).toBe(0);
  ws.setState({ status: 'open' });
  await settle();
  expect(memory.store.getState()).toMatchObject({ map: { model: 'a' }, loaded: true, error: false });
  ws.setState({ status: 'closed' });
  ws.setState({ status: 'open' });
  await settle();
  expect(reads()).toBe(2);
  stop();
  ws.setState({ status: 'closed' });
  ws.setState({ status: 'open' });
  await settle();
  expect(reads()).toBe(2);
});

test('the same state of the server reads the map once, another one again', async () => {
  const { memory, reads } = setup('open', () => json(200, null));
  memory.receiveServer(READY);
  memory.receiveServer({ ...READY });
  await settle();
  expect(reads()).toBe(1);
  expect(memory.store.getState()).toMatchObject({ map: null, loaded: true });
  memory.receiveServer({ kind: 'idle' });
  await settle();
  expect(reads()).toBe(2);
});

test('a late reply does not replace the one of a newer read', async () => {
  let answer = (_: Response) => {};
  const late = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  const { memory } = setup(
    'open',
    () => late,
    () => json(200, map('new')),
  );
  const first = memory.refresh();
  await memory.refresh();
  answer(json(200, map('old')));
  await first;
  expect(memory.store.getState().map?.model).toBe('new');
});

test('a read that fails keeps the map and says so', async () => {
  const { memory } = setup(
    'open',
    () => json(200, map('a')),
    () => json(500, { _tag: 'Internal', message: 'x' }),
  );
  await memory.refresh();
  await memory.refresh();
  expect(memory.store.getState()).toMatchObject({ map: { model: 'a' }, error: true });
});
