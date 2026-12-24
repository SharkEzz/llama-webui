// The production build as a process: how it starts, refuses to start, and reads its options.
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, expect, test } from 'vitest';
import { writeGguf } from './testing/gguf.ts';
import { startHub } from './testing/hub.ts';
import { freePort, LAUNCHER, launch, userEnv } from './testing/launch.ts';
import { FAKE, FAKE_BENCH, startFakeThrough } from './testing/llama.ts';
import { orAfter } from './testing/orAfter.ts';
import { seedWatchPort } from './testing/seed.ts';
import { type SseEvent, SseParser } from './testing/SseParser.ts';
import { tempDir } from './testing/tempDir.ts';
import { ofType, openWs } from './testing/ws.ts';

const dir = tempDir('lw-lifecycle-');
afterAll(() => dir[Symbol.dispose]());
let dirs = 0;
const dataDir = () => {
  const path = join(dir.path, `data-${++dirs}`);
  return tempDir('d-', path).path;
};

/** The launcher with `args`, from `cwd`: its stdout and stderr so far, and its exit code. */
function run(args: string[], cwd: string, env: Record<string, string | undefined> = userEnv()) {
  const proc: ChildProcessByStdio<null, Readable, Readable> = spawn(process.execPath, [LAUNCHER, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (c) => {
    stdout += c;
  });
  proc.stderr.on('data', (c) => {
    stderr += c;
  });
  const exited = new Promise<number | null>((done) => proc.once('exit', done));
  return { proc, exited, stdout: () => stdout, stderr: () => stderr };
}

/** The exit code within 5 s, else the process is killed and the test fails. */
async function exitCode(app: ReturnType<typeof run>) {
  const code = await orAfter(app.exited, 5000, 'timeout');
  if (code === 'timeout') app.proc.kill('SIGKILL');
  return code;
}

/** Whether `/api/health` answers on `port` before the process exits (5 s at most). */
async function answers(app: ReturnType<typeof run>, port: number) {
  for (let i = 0; i < 50 && app.proc.exitCode === null; i++) {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
    // An unread body leaves its stream pending.
    await res?.body?.cancel();
    if (res?.ok === true) return true;
    await sleep(100);
  }
  return false;
}

/** Stops the launcher (SIGTERM) and awaits its exit. */
async function stop(app: ReturnType<typeof run>) {
  if (app.proc.exitCode === null && app.proc.signalCode === null) app.proc.kill('SIGTERM');
  return app.exited;
}

test('a second instance on a taken port exits 1 and names it', async () => {
  await using first = await launch({ dataDir: dataDir() });
  const data = dataDir();
  const second = run(['--host', '127.0.0.1', '--port', String(first.port), '--data-dir', data], data);
  expect(await exitCode(second)).toBe(1);
  expect(second.stderr()).toContain(`cannot listen on 127.0.0.1:${first.port}: the port is already in use`);
  expect(second.stdout()).not.toContain('ready (');
}, 30_000);

test('a port taken by another process exits 1 the same way', async () => {
  const other = createServer();
  const port = await freePort();
  await new Promise<void>((r) => other.listen(port, '127.0.0.1', r));
  try {
    const data = dataDir();
    const app = run(['--host', '127.0.0.1', '--port', String(port), '--data-dir', data], data);
    expect(await exitCode(app)).toBe(1);
    expect(app.stderr()).toBe(`llama-webui: cannot listen on 127.0.0.1:${port}: the port is already in use\n`);
  } finally {
    await new Promise((r) => other.close(r));
  }
}, 30_000);

test('a second instance on the same port and data dir leaves the first one', async () => {
  const data = dataDir();
  await using first = await launch({ dataDir: data });
  const health = async () => (await (await fetch(`${first.base}/api/health`)).json()) as { bootId: string };
  const { bootId } = await health();
  const files = readdirSync(data).toSorted();
  const second = run(['--host', '127.0.0.1', '--port', String(first.port), '--data-dir', data], data);
  expect(await exitCode(second)).toBe(1);
  expect(second.stdout()).not.toContain('ready (');
  expect((await health()).bootId).toBe(bootId);
  expect(readdirSync(data).toSorted()).toEqual(files);
}, 30_000);

/**
 * The environment of a user with no `LLAMA_WEBUI_*` variable and a home of its own: should `.env` be missed, the
 * defaults stay inside `home` and the port the test expects goes unanswered (the default port is never asked for).
 */
const bare = (home: string, extra: Record<string, string> = {}) => {
  const env = userEnv();
  for (const k of Object.keys(env)) if (k.startsWith('LLAMA_WEBUI_')) delete env[k];
  return { ...env, HOME: home, XDG_DATA_HOME: home, ...extra };
};

test('a variable of .env sets the port, the environment wins over it', async () => {
  const data = dataDir();
  await seedWatchPort(data, await freePort());
  const fromFile = await freePort();
  writeFileSync(join(data, '.env'), `LLAMA_WEBUI_PORT=${fromFile}\nLLAMA_WEBUI_HOST=127.0.0.1\n`);
  const app = run(['--data-dir', data], data, bare(data));
  try {
    expect(await answers(app, fromFile)).toBe(true);
  } finally {
    expect(await stop(app)).toBe(0);
  }
  const fromEnv = await freePort();
  const env = run(['--data-dir', data], data, bare(data, { LLAMA_WEBUI_PORT: String(fromEnv) }));
  try {
    expect(await answers(env, fromEnv)).toBe(true);
  } finally {
    expect(await stop(env)).toBe(0);
  }
}, 30_000);

test('--env-override lets .env win over the environment', async () => {
  const data = dataDir();
  await seedWatchPort(data, await freePort());
  const fromFile = await freePort();
  writeFileSync(join(data, '.env'), `LLAMA_WEBUI_PORT=${fromFile}\nLLAMA_WEBUI_HOST=127.0.0.1\n`);
  const fromEnv = await freePort();
  const app = run(['--env-override', '--data-dir', data], data, bare(data, { LLAMA_WEBUI_PORT: String(fromEnv) }));
  try {
    expect(await answers(app, fromFile)).toBe(true);
  } finally {
    expect(await stop(app)).toBe(0);
  }
}, 30_000);

test('SIGTERM with the UI open stops in under 2 s', async () => {
  await using app = await launch({ dataDir: dataDir() });
  const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
  await client.next();
  const t0 = performance.now();
  app.proc.kill('SIGTERM');
  const code = await app.exited;
  expect(performance.now() - t0).toBeLessThan(2000);
  expect(code).toBe(0);
  expect((await client.closed).code).toBe(1001);
}, 30_000);

test('SIGTERM with llama-server running stops it and exits 0 in under 2 s', async () => {
  const data = dataDir();
  {
    await using app = await launch({ dataDir: data });
    const pid = await startFakeThrough(app.base);
    const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
    await client.next();
    const t0 = performance.now();
    app.proc.kill('SIGTERM');
    const code = await app.exited;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(code).toBe(0);
    expect((await client.closed).code).toBe(1001);
    expect(alive(pid)).toBe(false);
  }
  // The data folder opens again, the profile in it.
  await using again = await launch({ dataDir: data });
  const profiles = (await (await fetch(`${again.base}/api/profiles`)).json()) as unknown[];
  expect(profiles).toHaveLength(1);
}, 30_000);

test('SIGTERM with the UI open and a reply streaming stops in under 2 s, ends the stream with done and saves the reply stopped', async () => {
  const data = dataDir();
  await using app = await launch({ dataDir: data });
  // One chunk, then ten seconds of silence: the reply is still being written when the app stops.
  const pid = await startFakeThrough(app.base, { FAKE_CHAT_DELAY_MS: '10000' });
  const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
  await client.next();
  const post = (path: string, body: unknown) =>
    fetch(`${app.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const { id } = (await (await post('/api/chat', {})).json()) as { id: number };
  const res = await post(`/api/chat/${id}/messages`, { content: 'Hi' });
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  if (reader === undefined) throw new Error('the reply has no body');
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  /** Reads until `until` holds for the events read so far, or the stream ends (or breaks). */
  const readUntil = async (until: () => boolean) => {
    while (!until()) {
      const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (chunk.done) return;
      // A fetch body's chunks are bytes (its stream is typed `any`)
      if (!(chunk.value instanceof Uint8Array)) throw new Error('the reply body is not bytes');
      events.push(...parser.push(decoder.decode(chunk.value, { stream: true })));
    }
  };
  await readUntil(() => events.some((e) => e.event === 'delta'));
  const delta = JSON.parse(events.find((e) => e.event === 'delta')?.data ?? '{}') as { reasoning?: string };
  const t0 = performance.now();
  app.proc.kill('SIGTERM');
  await readUntil(() => false);
  const code = await app.exited;
  expect(performance.now() - t0).toBeLessThan(2000);
  expect(code).toBe(0);
  expect((await client.closed).code).toBe(1001);
  const last = events.at(-1);
  expect(last?.event).toBe('done');
  const done = JSON.parse(last?.data ?? '{}') as { message: { status: string; reasoning: string } };
  expect(done.message.status).toBe('stopped');
  expect(done.message.reasoning).toBe(delta.reasoning);
  const db = new DatabaseSync(join(data, 'llama-webui.sqlite'), { readOnly: true });
  try {
    expect(db.prepare("SELECT status, reasoning FROM messages WHERE role = 'assistant'").all()).toEqual([
      { status: 'stopped', reasoning: delta.reasoning },
    ]);
  } finally {
    db.close();
  }
  expect(alive(pid)).toBe(false);
}, 30_000);

test('SIGTERM during a benchmark ends it interrupted, tells the open page and kills llama-bench', async () => {
  const data = dataDir();
  // The fakes behind wrappers of the test's own: llama-bench records its pid (`exec` keeps it), then runs ten
  // seconds a step.
  const bin = join(data, 'bin');
  mkdirSync(bin);
  const pids = join(data, 'bench-pids');
  const wrapper = (target: string, record: boolean) =>
    `#!/bin/sh\n${record ? `echo $$ >> '${pids}'\n` : ''}exec '${target}' "$@"\n`;
  writeFileSync(join(bin, 'fake-llama-server'), wrapper(FAKE, false), { mode: 0o755 });
  writeFileSync(join(bin, 'fake-llama-bench'), wrapper(FAKE_BENCH, true), { mode: 0o755 });
  const model = join(data, 'm.gguf');
  await writeGguf(model, { 'general.architecture': { type: 'string', value: 'llama' } }, []);
  await using app = await launch({
    dataDir: data,
    env: { LLAMA_WEBUI_TEST_MONITOR: 'stub', FAKE_BENCH_STEP_MS: '10000' },
  });
  const call = (method: string, path: string, body: unknown) =>
    fetch(`${app.base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  // The model under the models folder: a run of a file elsewhere is refused.
  const settings = await call('PATCH', '/api/settings', { binary: join(bin, 'fake-llama-server'), modelsDir: data });
  expect(settings.status).toBe(200);
  await settings.body?.cancel();
  const spec = {
    kind: 'bench',
    modelPath: model,
    mmprojPath: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    params: {},
    serverArgs: [],
  };
  const res = await call('POST', '/api/bench/run', { spec });
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: number };
  const recorded = () => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : []);
  for (let i = 0; i < 100 && recorded().length === 0; i++) await sleep(50);
  const [pid] = recorded();
  if (pid === undefined) throw new Error('llama-bench never started');
  expect(alive(pid)).toBe(true);
  const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
  await client.next();
  const t0 = performance.now();
  app.proc.kill('SIGTERM');
  const code = await app.exited;
  expect(performance.now() - t0).toBeLessThan(2000);
  expect(code).toBe(0);
  expect((await client.closed).code).toBe(1001);
  // The end of the run reached the page before its socket closed: the run interrupted, then no live.
  const ends = client.messages.flatMap((m): Array<[string, string | null | undefined]> => {
    const { type, payload } = m as { type: string; payload: { id?: number; status?: string } | null };
    if (type === 'bench-run' && payload?.id === id) return [[type, payload.status]];
    return type === 'bench-progress' && payload === null ? [[type, null]] : [];
  });
  expect(ends).toEqual([
    ['bench-run', 'interrupted'],
    ['bench-progress', null],
  ]);
  expect(alive(pid)).toBe(false);
  const db = new DatabaseSync(join(data, 'llama-webui.sqlite'), { readOnly: true });
  try {
    expect(db.prepare('SELECT status, error FROM bench_runs WHERE id = ?').all(id)).toEqual([
      { status: 'interrupted', error: 'interrupted (llama-webui stopped)' },
    ]);
  } finally {
    db.close();
  }
}, 30_000);

test('SIGTERM during a quality run saves it interrupted, tells the open page and keeps its finished items', async () => {
  const data = dataDir();
  // Twenty invented questions where the dataset cache reads them (the newest file of the benchmark's folder).
  const questions = Array.from({ length: 20 }, (_, i) => ({
    id: `q${i + 1}`,
    question: `Which of these is the number ${i + 1}?`,
    choices: ['One', 'Two', 'Three', 'Four'],
    answer: i % 4,
    category: 'invented',
  }));
  mkdirSync(join(data, 'quality', 'mmlu-pro'), { recursive: true });
  writeFileSync(
    join(data, 'quality', 'mmlu-pro', 'lifecycle.json'),
    JSON.stringify({ benchmark: 'mmlu-pro', version: 'lifecycle', questions }),
  );
  const call = async (base: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  };
  interface Detail {
    run: { status: string; error: { tag: string } | null; counts: { total: number; done: number } };
  }
  interface Outcomes {
    outcomes: ReadonlyArray<{ status: string }>;
  }
  let id = 0;
  let finished = 0;
  {
    await using app = await launch({ dataDir: data, env: { LLAMA_WEBUI_TEST_MONITOR: 'stub' } });
    // A reply takes about two seconds (one chunk every 25 ms), ends with a letter, and the server has one slot: the
    // run asks one question at a time.
    const pid = await startFakeThrough(app.base, { FAKE_CHAT_DELAY_MS: '25', FAKE_CHAT_TAIL: '\n\nAnswer: A' });
    const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
    await client.next();
    const started = await call(app.base, 'POST', '/api/quality/runs', { benchmark: 'mmlu-pro', size: 200 });
    expect(started.status).toBe(202);
    id = (started.json as { id: number }).id;
    // Relies on `total_slots: 1` in the fake's `props.json`: one item at a time, the first ends after about 2 s (20 s of wait).
    for (let i = 0; i < 400 && finished === 0; i++) {
      await sleep(50);
      finished = ((await call(app.base, 'GET', `/api/quality/runs/${id}/outcomes`)).json as Outcomes).outcomes.length;
    }
    expect(finished).toBeGreaterThan(0);
    const t0 = performance.now();
    app.proc.kill('SIGTERM');
    const code = await app.exited;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(code).toBe(0);
    expect((await client.closed).code).toBe(1001);
    // The end of the run reached the page before its socket closed: the run interrupted, then no live.
    const ends = client.messages.flatMap((m): Array<[string, string | null]> => {
      const { type, payload } = m as { type: string; payload: { id?: number; status?: string } | null };
      if (type === 'quality-run' && payload?.id === id && payload.status !== 'running') {
        return [[type, payload.status ?? null]];
      }
      return type === 'quality-progress' && payload === null ? [[type, null]] : [];
    });
    expect(ends.slice(-2)).toEqual([
      ['quality-run', 'interrupted'],
      ['quality-progress', null],
    ]);
    expect(alive(pid)).toBe(false);
  }
  // The next start finds the run interrupted, with the items that were finished.
  await using again = await launch({ dataDir: data, env: { LLAMA_WEBUI_TEST_MONITOR: 'stub' } });
  const { run: saved } = (await call(again.base, 'GET', `/api/quality/runs/${id}`)).json as Detail;
  const { outcomes: items } = (await call(again.base, 'GET', `/api/quality/runs/${id}/outcomes`)).json as Outcomes;
  expect(saved.status).toBe('interrupted');
  expect(saved.error?.tag).toBe('Interrupted');
  expect(saved.counts.total).toBe(20);
  expect(items.length).toBeGreaterThanOrEqual(finished);
  expect(items.length).toBeLessThan(20);
  expect(saved.counts.done).toBe(items.length);
  expect(items.map((item) => item.status)).not.toContain('error');
}, 60_000);

test("SIGTERM with the monitor's programs running leaves none of them", async () => {
  const data = dataDir();
  // A fake nvidia-smi, one process as the real one is: each run records its pid, the stream prints one card every
  // 100 ms, a query prints nothing. (A shell loop would fork a `sleep` per line: once killed, its zombie is reaped
  // by this machine's init process only after a second or two, and the spawner waits for the whole group.)
  const smi = join(data, 'nvidia-smi');
  const pids = join(data, 'smi-pids');
  writeFileSync(
    smi,
    `#!${process.execPath}
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
if (!process.argv.includes('-lms')) process.exit(0);
const line = '0, GPU-00000000-0000-0000-0000-000000000001, Fake GPU, 5, 1024, 8192, 40, 50.00, 00000000:01:00.0';
setInterval(() => process.stdout.write(line + '\\n'), 100);
`,
    { mode: 0o755 },
  );
  await using app = await launch({
    dataDir: data,
    // NVML cannot load: the collectors fall back to the nvidia-smi named by the variable.
    env: { LLAMA_WEBUI_NVML_LIB: join(data, 'no-such-libnvidia-ml.so'), LLAMA_WEBUI_NVIDIA_SMI: smi },
  });
  const client = await openWs(`${app.base.replace('http', 'ws')}/ws`);
  const withCard = (message: unknown) =>
    ofType('snapshot')(message) && JSON.stringify(message).includes('nvidia:GPU-00000000-0000-0000-0000-000000000001');
  await client.next(withCard, 10_000);
  const recorded = () => readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  expect(recorded().length).toBeGreaterThan(0);
  const t0 = performance.now();
  app.proc.kill('SIGTERM');
  const code = await app.exited;
  expect(performance.now() - t0).toBeLessThan(2000);
  expect(code).toBe(0);
  expect((await client.closed).code).toBe(1001);
  // Read again: a run started during the stop is checked too.
  expect(recorded().filter(alive)).toEqual([]);
}, 30_000);

test('a data directory of the Nitro server opens untouched', async () => {
  const data = dataDir();
  copyFileSync(join(import.meta.dirname, 'db/fixtures/legacy-v17.sqlite'), join(data, 'llama-webui.sqlite'));
  await using app = await launch({ dataDir: data });
  const settings = (await (await fetch(`${app.base}/api/settings`)).json()) as { port: number; hiddenGpus: string[] };
  expect(settings.port).toBe(8123);
  expect(settings.hiddenGpus).toEqual(['GPU-1']);
}, 30_000);

test('the build never connects to the Effect DevTools', async () => {
  let connections = 0;
  let upgrades = 0;
  const devtools = createHttpServer();
  devtools.on('connection', () => {
    connections += 1;
  });
  devtools.on('upgrade', (_req, socket) => {
    upgrades += 1;
    socket.destroy();
  });
  const port = await freePort();
  await new Promise<void>((listening) => devtools.listen(port, '127.0.0.1', listening));
  try {
    await using _app = await launch({
      dataDir: dataDir(),
      env: { LLAMA_WEBUI_DEVTOOLS_URL: `ws://127.0.0.1:${port}` },
    });
    // Longer than the DevTools client waits for its first connection (1 s): it would have connected by now.
    await sleep(1500);
    expect({ upgrades, connections }).toEqual({ upgrades: 0, connections: 0 });
  } finally {
    devtools.close();
  }
}, 30_000);

/** Whether a process with this pid exists (signal 0). */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('an exit without its finalizers leaves no llama-server', async () => {
  const fixture = join(import.meta.dirname, 'testing/fixtures/exitWithServer.ts');
  const proc = spawn(process.execPath, [fixture], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (c) => {
    stdout += c;
  });
  proc.stderr.on('data', (c) => {
    stderr += c;
  });
  const exited = new Promise<number | null>((done) => proc.once('exit', done));
  const code = await orAfter(exited, 10_000, 'timeout');
  if (code === 'timeout') proc.kill('SIGKILL');
  expect(code, stderr).toBe(1);
  const pid = Number(stdout.trim());
  expect(pid, stdout).toBeGreaterThan(0);
  // The supervisor's `exit` handler sends SIGKILL; the kernel's pdeathsig (setpriv) and the spawner's own `exit`
  // handler would kill it too: this proves the outcome, not which of them did it.
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(20);
  expect(alive(pid)).toBe(false);
}, 30_000);

test('SIGTERM during a download keeps its .part and the next start resumes it', async () => {
  const data = dataDir();
  const home = join(data, 'home');
  mkdirSync(join(home, 'models'), { recursive: true });
  // A model of 256 KiB on the fake Hub (loopback); its CDN sends the first 64 KiB, then nothing more.
  const body = Buffer.alloc(256 * 1024, 'q');
  const first = 64 * 1024;
  const hub = await startHub({ repos: [{ id: 'org/repo', files: { 'Model-Q4_K_M.gguf': body } }] });
  try {
    hub.fail('cdn', { stall: first });
    // A home of the test's own (the models folder its `~/models`), the fake Hub, a fake token (never the user's).
    const token = 'hf_lifecycle_fake';
    const env = {
      HOME: home,
      XDG_DATA_HOME: join(home, 'data'),
      XDG_CONFIG_HOME: join(home, 'config'),
      LLAMA_WEBUI_TEST_MONITOR: 'stub',
      HF_HOME: join(home, 'hf'),
      HF_TOKEN: token,
      HUGGING_FACE_HUB_TOKEN: '',
      HF_TOKEN_PATH: join(home, 'hf', 'token'),
      HF_ENDPOINT: hub.url,
    };
    const dest = join(home, 'models', 'org', 'repo', 'Model-Q4_K_M.gguf');
    const sizeOf = (path: string) => {
      try {
        return statSync(path).size;
      } catch {
        return null;
      }
    };
    let id: number;
    {
      await using app = await launch({ dataDir: data, env });
      const res = await fetch(`${app.base}/api/downloads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'org/repo', revision: hub.shaOf('org/repo'), keys: ['Model-Q4_K_M.gguf'] }),
      });
      // On a refusal (a 507 `Not enough disk space` on a full disk), the failure shows the server's answer.
      const reply = await res.text();
      expect(res.status, reply).toBe(202);
      const created = JSON.parse(reply) as { items: Array<{ id: number }> };
      id = created.items[0]?.id ?? 0;
      for (let i = 0; i < 250 && sizeOf(`${dest}.part`) !== first; i++) await sleep(20);
      expect(sizeOf(`${dest}.part`)).toBe(first);
      const t0 = performance.now();
      app.proc.kill('SIGTERM');
      const code = await app.exited;
      expect(performance.now() - t0).toBeLessThan(2000);
      expect(code).toBe(0);
    }
    // The `.part` kept as it was, the item still `downloading`.
    expect(sizeOf(`${dest}.part`)).toBe(first);
    expect(sizeOf(dest)).toBeNull();
    const db = new DatabaseSync(join(data, 'llama-webui.sqlite'), { readOnly: true });
    try {
      expect(db.prepare('SELECT id, status FROM downloads').all()).toEqual([{ id, status: 'downloading' }]);
    } finally {
      db.close();
    }
    // The next start resumes it from the `.part`, and finishes it.
    await using again = await launch({ dataDir: data, env });
    let status = '';
    for (let i = 0; i < 250 && status !== 'done'; i++) {
      const list = (await (await fetch(`${again.base}/api/downloads`)).json()) as { items: Array<{ status: string }> };
      status = list.items[0]?.status ?? '';
      if (status !== 'done') await sleep(20);
    }
    expect(status).toBe('done');
    const cdn = hub.requests().filter((r) => r.route === 'cdn');
    expect(cdn.map((r) => r.headers.range)).toEqual([undefined, `bytes=${first}-`]);
    // The token goes to the Hub on each start, the resumed request's included, and never to the CDN (another origin).
    const resolve = hub.requests().filter((r) => r.route === 'resolve');
    expect(resolve).toHaveLength(2);
    expect(resolve.map((r) => r.headers.authorization)).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
    expect(cdn.map((r) => r.headers.authorization)).toEqual([undefined, undefined]);
    expect(readFileSync(dest).equals(body)).toBe(true);
    expect(sizeOf(`${dest}.part`)).toBeNull();
  } finally {
    await hub.close();
  }
}, 30_000);

test('OTLP export sends traces and metrics on shutdown and respects the 2 s budget when unreachable', async () => {
  const received: Array<{ url: string; contentType: string | undefined; body: string }> = [];
  const collector = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        url: req.url ?? '',
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  const port = await freePort();
  await new Promise<void>((r) => collector.listen(port, '127.0.0.1', r));
  try {
    const data = dataDir();
    await using app = await launch({
      dataDir: data,
      env: {
        LLAMA_WEBUI_TEST_MONITOR: 'stub',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
        OTEL_SERVICE_NAME: 'llama-webui-lifecycle',
      },
    });
    const health = await fetch(`${app.base}/api/health`);
    expect(health.status).toBe(200);
    await health.body?.cancel();
    const t0 = performance.now();
    app.proc.kill('SIGTERM');
    expect(await app.exited).toBe(0);
    expect(performance.now() - t0).toBeLessThan(2000);
    const traces = received
      .filter((r) => r.url === '/v1/traces')
      .map((r) => r.body)
      .join('\n');
    const metrics = received
      .filter((r) => r.url === '/v1/metrics')
      .map((r) => r.body)
      .join('\n');
    expect(traces).toContain('llama-webui-lifecycle');
    expect(traces).toContain('Shutdown.run');
    expect(metrics).toContain('llama_webui_http_requests');
    expect(metrics).toContain('llama_webui_shutdown_steps_duration');
  } finally {
    await new Promise((r) => collector.close(r));
  }

  // A silent collector that never answers must not push SIGTERM past the 2 s shutdown budget.
  const stuck = createHttpServer((_req, _res) => {
    // Intentionally never answers.
  });
  const stuckPort = await freePort();
  await new Promise<void>((r) => stuck.listen(stuckPort, '127.0.0.1', r));
  try {
    const data = dataDir();
    await using app = await launch({
      dataDir: data,
      env: {
        LLAMA_WEBUI_TEST_MONITOR: 'stub',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${stuckPort}`,
      },
    });
    const health = await fetch(`${app.base}/api/health`);
    expect(health.status).toBe(200);
    await health.body?.cancel();
    const t0 = performance.now();
    app.proc.kill('SIGTERM');
    expect(await app.exited).toBe(0);
    expect(performance.now() - t0).toBeLessThan(2000);
  } finally {
    stuck.closeAllConnections();
    await new Promise((r) => stuck.close(r));
  }
}, 30_000);
