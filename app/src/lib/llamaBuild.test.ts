import { Api, type LlamaBuildStatus } from '@llama-webui/shared';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeCall } from './api';
import { makeLlamaBuildStore } from './llamaBuild';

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

const status = (patch: Partial<LlamaBuildStatus>): LlamaBuildStatus => ({
  binary: 'llama-server',
  build: null,
  current: null,
  path: '/data/llama.cpp/repo',
  cloned: true,
  latest: null,
  behind: null,
  checkedAt: null,
  busy: null,
  error: null,
  ...patch,
});

/** The store on a server that gives `answer`, and the requests it got. */
const store = (answer: (route: string) => Response | Promise<Response>) => {
  const asked: string[] = [];
  const build = makeLlamaBuildStore({
    call: makeCall(Api, (async (input: string | URL, init?: RequestInit) => {
      const route = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      asked.push(route);
      return answer(route);
    }) as typeof fetch),
  });
  return { build, asked };
};

test('opening the page checks for updates once llama.cpp is cloned, and not before', async () => {
  const cloned = store((route) => json(200, status({ behind: route.startsWith('POST') ? 12 : 3 })));
  await cloned.build.getState().open();
  expect(cloned.asked).toEqual(['GET /api/llama-build', 'POST /api/llama-build/check']);
  expect(cloned.build.getState().status?.behind).toBe(12);

  const absent = store(() => json(200, status({ cloned: false })));
  await absent.build.getState().open();
  expect(absent.asked).toEqual(['GET /api/llama-build']);
});

test('a clone another page asked for is waited for', async () => {
  const { build, asked } = store((route) =>
    json(200, route.startsWith('POST') ? status({}) : status({ cloned: false, busy: 'clone' })),
  );
  await build.getState().open();
  expect(asked).toEqual(['GET /api/llama-build', 'POST /api/llama-build/clone']);
  expect(build.getState()).toMatchObject({ working: null, status: { cloned: true } });
});

test('a failed clone is shown and can be asked for again; a failed opening is silent', async () => {
  const shown = vi.spyOn(toast, 'error').mockReturnValue(1);
  const { build, asked } = store(() => json(502, { _tag: 'GitFailed', message: 'GitHub unreachable' }));
  await build.getState().open();
  expect(shown).not.toHaveBeenCalled();
  await build.getState().clone();
  expect(shown).toHaveBeenCalledWith('GitHub unreachable');
  expect(build.getState().working).toBeNull();
  await build.getState().clone();
  expect(asked.filter((route) => route.startsWith('POST'))).toHaveLength(2);
});

test('a second check asked for during the first is not sent, and a slow read does not undo it', async () => {
  const slow = Promise.withResolvers<Response>();
  const { build, asked } = store((route) =>
    route.startsWith('GET') ? slow.promise : json(200, status({ behind: 5 })),
  );
  const loading = build.getState().load();
  await Promise.all([build.getState().check(), build.getState().check()]);
  slow.resolve(json(200, status({ behind: 1 })));
  await loading;
  expect(asked.filter((route) => route.startsWith('POST'))).toHaveLength(1);
  expect(build.getState().status?.behind).toBe(5);
});

test('a read sent during a clone or a check does not throw its reply away, whichever ends first', async () => {
  for (const readEndsFirst of [true, false]) {
    const read = Promise.withResolvers<Response>();
    const cloning = Promise.withResolvers<Response>();
    const { build } = store((route) => (route.startsWith('GET') ? read.promise : cloning.promise));
    const clone = build.getState().clone();
    const load = build.getState().load();
    const ends = [
      async () => {
        read.resolve(json(200, status({ cloned: false, busy: 'clone' })));
        await load;
      },
      async () => {
        cloning.resolve(json(200, status({ behind: 5 })));
        await clone;
      },
    ];
    for (const end of readEndsFirst ? ends : ends.toReversed()) await end();
    expect(build.getState().status).toMatchObject({ cloned: true, behind: 5, busy: null });
  }
});
