// Imitates llama-server for the bench runner and parser tests. Plain Node script (erasable TypeScript).
import { readFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

/** Exits once stdout and stderr are flushed: `process.exit` drops the writes still queued on a pipe. */
const exit = async (code: number): Promise<never> => {
  for (const s of [process.stdout, process.stderr]) await new Promise<void>((done) => s.write("", () => done()));
  process.exit(code);
};

/** A fetch-style handler on node:http: the request is aborted when the client goes away, the body is streamed. */
function serve(port: number, hostname: string, handler: (req: Request) => Response | Promise<Response>) {
  const listener: RequestListener = async (inc, out) => {
    const ac = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    out.on("close", () => {
      if (out.writableFinished) return;
      ac.abort();
      void reader?.cancel().catch(() => {});
    });
    const method = inc.method ?? "GET";
    const body = method === "GET" || method === "HEAD" ? undefined : (Readable.toWeb(inc) as ReadableStream<Uint8Array>);
    let res: Response;
    try {
      const init = { method, headers: inc.headers as Record<string, string>, body, signal: ac.signal, duplex: "half" };
      res = await handler(new Request(`http://${hostname}:${port}${inc.url ?? "/"}`, init as RequestInit));
    } catch (e) {
      res = new Response(String(e), { status: 500 });
    }
    out.writeHead(res.status, Object.fromEntries(res.headers));
    if (!res.body) return void out.end();
    reader = res.body.getReader();
    try {
      for (let r = await reader.read(); !r.done; r = await reader.read()) out.write(r.value);
      out.end();
    } catch {
      out.destroy();
    }
  };
  const server = tls === null ? createServer(listener) : createTlsServer(tls, listener);
  server.listen(port, hostname);
  return server;
}

/** A fixture file with its content type. */
const file = async (path: string) =>
  new Response(await readFile(path), {
    headers: { "content-type": path.endsWith(".json") ? "application/json;charset=utf-8" : "text/plain;charset=utf-8" },
  });

const args = process.argv.slice(2);
if (args.includes("--help")) {
  // A short catalogue, so a --help call (flag catalogue) exits at once instead of starting a server on 8080.
  process.stdout.write("----- common params -----\n\n-c,    --ctx-size N                     size of the prompt context\n");
  await exit(0);
}
if (args.includes("--version")) {
  process.stderr.write("version: 0.0.0-fake (build 1, commit fake)\n");
  await exit(0);
}
if (args.includes("--list-devices")) {
  // Two CUDA cards, those of CUDA_VISIBLE_DEVICES when it is set (`0`, `0,1`, empty for none), as the driver hides them.
  if (process.env.FAKE_LIST_FAIL !== undefined) await exit(1);
  const visible = (process.env.CUDA_VISIBLE_DEVICES ?? "0,1").split(",").filter(Boolean);
  // As llama-server does: it reads the variables that name devices first, and exits on one it does not have.
  for (const name of ["LLAMA_ARG_DEVICE", "MTMD_BACKEND_DEVICE"]) {
    const unknown = process.env[name]?.split(",").find((device) => !visible.some((_, i) => device === `CUDA${i}`));
    if (unknown === undefined || unknown === "none") continue;
    process.stderr.write(`error while handling environment variable "${name}": invalid device: ${unknown}\n`);
    await exit(1);
  }
  const lines = visible.map((_, i) => `  CUDA${i}: NVIDIA Fake (16000 MiB, 15000 MiB free)`);
  process.stdout.write(`Available devices:\n${lines.length > 0 ? lines.join("\n") : "  (none)"}\n`);
  await exit(0);
}
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const port = Number(valueOf("--port") ?? 8080);
// The first of the addresses: the real one listens on each.
const host = (valueOf("--host") ?? "127.0.0.1").split(",")[0]!.trim();
const apiPrefix = valueOf("--api-prefix") ?? process.env.LLAMA_ARG_API_PREFIX ?? "";
// As llama-server does: the keys of LLAMA_API_KEY and of --api-key add up, and any of them opens the server.
const apiKeys = [process.env.LLAMA_API_KEY, valueOf("--api-key")].flatMap((keys) => (keys ?? "").split(",")).filter(Boolean);
// As llama-server does: HTTPS only, once it has both files (its flags win over its variables), else plain HTTP.
const keyFile = valueOf("--ssl-key-file") ?? process.env.LLAMA_ARG_SSL_KEY_FILE ?? "";
const certFile = valueOf("--ssl-cert-file") ?? process.env.LLAMA_ARG_SSL_CERT_FILE ?? "";
const tls = keyFile !== "" && certFile !== "" ? { key: await readFile(keyFile), cert: await readFile(certFile) } : null;
const slow = process.env.FAKE_SLOW_ARG !== undefined && args.includes(process.env.FAKE_SLOW_ARG);
const loadMs = slow ? Number(process.env.FAKE_SLOW_MS ?? 5000) : Number(process.env.FAKE_LOAD_MS ?? 300);
const t0 = Date.now();
const dir = import.meta.dirname;
const log = (s: string) => process.stderr.write(`0.00.000.000 I ${s}\n`);

log("srv  main: loading model");
log(`srv  main: cwd ${process.cwd()}`);
// FAKE_ECHO_ENV=A,B: one line per variable, its value as the fake sees it.
for (const name of (process.env.FAKE_ECHO_ENV ?? "").split(",").filter(Boolean)) {
  log(`srv  main: env ${name}=${process.env[name] ?? "(unset)"}`);
}
// As llama-server: what --moe-cache-fit picked, with -cmoe when the arguments do not place the experts.
if (args.includes("--moe-cache-fit")) {
  const placed = args.includes("-cmoe") ? "" : "-cmoe ";
  log("common_moe_cache_fit: MoE cache arguments, 20400 MiB of experts in the CPU:");
  log(`common_moe_cache_fit: same as: ${placed}--moe-cache-mib 8751 --moe-cache-host-mib 0 -lm none -t 6 -tb 6 -ub 8192`);
}
if (process.env.FAKE_EXIT_LINES !== undefined) {
  for (const l of process.env.FAKE_EXIT_LINES.split("|")) log(l);
  await exit(1);
}
if (process.env.FAKE_FAIL_ARG !== undefined && args.includes(process.env.FAKE_FAIL_ARG)) {
  log("ggml_cuda: out of memory");
  // FAKE_TAIL: a last line written without its newline.
  if (process.env.FAKE_TAIL !== undefined) process.stderr.write(process.env.FAKE_TAIL);
  await exit(1);
}
const sseEnabled = process.env.FAKE_SSE === "1";
const sseStages = (process.env.FAKE_SSE_STAGES ?? "text_model").split(",").filter(Boolean);
const sseStageOnly = process.env.FAKE_SSE_STAGE_ONLY === "1";
const sseMemory = {
  n_ctx: Number(process.env.FAKE_N_CTX ?? 40192),
  devices: [
    { kind: "device", name: "CUDA0", total: 24 * 1024 ** 3, free: 10 * 1024 ** 3, model: 12 * 1024 ** 3, context: 2 * 1024 ** 3, compute: 512 * 1024 ** 2 },
    { kind: "host", name: "Host", model: 0, context: 0, compute: 128 * 1024 ** 2 },
  ],
};
// FAKE_SSE_WAKE_CONTEXT_MIB: the reload after a sleep reports its memory too, with that much context on CUDA0.
const wakeContextMib = process.env.FAKE_SSE_WAKE_CONTEXT_MIB;
const sseWakeMemory =
  wakeContextMib === undefined
    ? undefined
    : { ...sseMemory, devices: sseMemory.devices.map((d) => (d.name === "CUDA0" ? { ...d, context: Number(wakeContextMib) * 1024 ** 2 } : d)) };
const sseClients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const sseEnc = new TextEncoder();
let sseLastEvent: unknown = null;
let isSleeping = false;
// The first load only: llama-server answers 503 until then, and never again (not during a reload after a sleep).
let isLoading = loadMs > 0;
/** The reload after a sleep, while it runs: the requests that need the model wait for it. */
let waking: Promise<void> | null = null;
// FAKE_SSE_REFUSE_AFTER_SLEEP=1: entering sleep cuts the /models/sse streams, and the next request of it answers 503.
const sseRefuseAfterSleep = process.env.FAKE_SSE_REFUSE_AFTER_SLEEP === "1";
let sseRefusePending = false;
let sseRefused = 0;
// FAKE_SLEEP_IDLE_MS: sleeps after that long without a request that needs the model, as --sleep-idle-seconds does.
// /slots and the completions put the sleep off; /health, /props, /metrics and /models/sse do not. Only the arrival of
// a request counts: a reply longer than the delay does not hold the sleep off.
const sleepIdleMs = Number(process.env.FAKE_SLEEP_IDLE_MS ?? 0);
let idleTimer: NodeJS.Timeout | null = null;

function sseEmit(event: string, data?: Record<string, unknown>) {
  if (!sseEnabled) return;
  const payload = { model: "fake-model", event, ...(data === undefined ? {} : { data }) };
  sseLastEvent = payload;
  const bytes = sseEnc.encode(`data: ${JSON.stringify(payload)}\n\n`);
  for (const client of sseClients) {
    try {
      client.enqueue(bytes);
    } catch {
      sseClients.delete(client);
    }
  }
}

function enterSleep() {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = null;
  isSleeping = true;
  sseEmit("status_change", { status: "sleeping" });
  if (sseRefuseAfterSleep) {
    sseRefusePending = true;
    for (const client of sseClients) {
      try { client.close(); } catch {}
    }
    sseClients.clear();
  }
}

/** Starts the idle delay over. */
function touch() {
  if (sleepIdleMs <= 0) return;
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!isLoading && !isSleeping) enterSleep();
  }, sleepIdleMs);
}

/** Loads the model in FAKE_LOAD_MS, telling /models/sse about it; resolves once it is loaded. */
function runLoadCycle(firstLoad: boolean): Promise<void> {
  if (firstLoad) isLoading = loadMs > 0;
  const { promise, resolve } = Promise.withResolvers<void>();
  const loaded = () => {
    isLoading = false;
    isSleeping = false;
    sseEmit("status_change", firstLoad ? { status: "loaded", info: { id: "fake-model" }, memory: sseMemory } : { status: "loaded", memory: sseWakeMemory });
    touch();
    resolve();
  };
  sseEmit("status_change", { status: "loading" });
  if (loadMs <= 0) {
    loaded();
    return promise;
  }
  if (sseEnabled) {
    const steps = sseStages.flatMap((stage) => [
      { stage, value: 0 },
      { stage, value: 0.5 },
      { stage, value: 1 },
    ]);
    const stepMs = Math.max(10, Math.floor(loadMs / (steps.length + 1)));
    steps.forEach((step, idx) => {
      setTimeout(() => {
        sseEmit("status_change", {
          status: "loading",
          progress: sseStageOnly && step.stage === "mmproj_model" && step.value === 0
            ? { stage: step.stage }
            : { stages: sseStages, current: step.stage, value: step.value },
        });
      }, stepMs * idx);
    });
  }
  setTimeout(() => {
    if (sseEnabled && process.env.FAKE_SSE_FAIL === "1") {
      sseEmit("status_change", { status: "unloaded", exit_code: 1 });
      log("failed to load model");
      void exit(1);
      return;
    }
    loaded();
  }, loadMs);
  return promise;
}

/**
 * A request that needs the model: it puts the idle sleep off, wakes a sleeping server and waits until the model is
 * back, as llama-server does (it answers /health with 200 meanwhile, and refuses nothing).
 */
async function needsModel() {
  touch();
  if (isSleeping && waking === null) {
    waking = runLoadCycle(false).finally(() => {
      waking = null;
    });
  }
  if (waking !== null) await waking;
}

const server = serve(port, host, async (req) => {
  // Under `--api-prefix`, nothing is served outside it.
  const { pathname } = new URL(req.url);
  if (!pathname.startsWith(`${apiPrefix}/`)) return new Response('{"error":{"type":"not_found_error"}}', { status: 404 });
  const path = pathname.slice(apiPrefix.length);
  const loading = isLoading || Date.now() - t0 < loadMs;
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (apiKeys.length > 0 && path !== "/health" && !apiKeys.includes(bearer)) {
    return Response.json({ error: { code: 401, message: "Invalid API Key", type: "authentication_error" } }, { status: 401 });
  }
  if (path === "/test/sse-refused") return Response.json({ refused: sseRefused });
  if (path === "/models/sse" && sseEnabled) {
    if (sseRefusePending) {
      sseRefusePending = false;
      sseRefused++;
      return new Response("", { status: 503 });
    }
    if (process.env.FAKE_SSE_STALL === "headers") {
      await new Promise<void>((done) => req.signal.addEventListener("abort", () => done(), { once: true }));
      return new Response(null, { status: 204 });
    }
    let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
        if (process.env.FAKE_SSE_STALL === "events") {
          c.enqueue(sseEnc.encode(": waiting\n\n"));
        } else {
          sseClients.add(c);
          if (sseLastEvent !== null) c.enqueue(sseEnc.encode(`data: ${JSON.stringify(sseLastEvent)}\n\n`));
        }
        req.signal.addEventListener("abort", () => {
          sseClients.delete(c);
          try { c.close(); } catch {}
        });
      },
      cancel() {
        if (ctrl !== null) sseClients.delete(ctrl);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }
  if (path === "/health") return loading ? new Response('{"error":{"type":"unavailable_error"}}', { status: 503 }) : Response.json({ status: "ok" });
  if (loading) return new Response("", { status: 503 });
  if (path === "/test/sleep" && req.method === "POST" && sseEnabled) {
    enterSleep();
    return new Response(null, { status: 204 });
  }
  if (path === "/completion" && req.method === "POST") {
    await needsModel();
    const body = (await req.json()) as { n_predict?: number };
    // FAKE_COMPLETION_DELAY_MS: /completion answers that late (a request that gets no response in time).
    const completionDelay = Number(process.env.FAKE_COMPLETION_DELAY_MS ?? 0);
    if (completionDelay > 0) await sleep(completionDelay);
    if (process.env.FAKE_CRASH_ON_PREDICT !== undefined && body.n_predict === Number(process.env.FAKE_CRASH_ON_PREDICT)) {
      // Dies mid-request, as llama-server does on a CUDA out-of-memory: the socket closes, no answer.
      log("CUDA error: out of memory");
      setTimeout(() => process.exit(1), 20);
      return new Promise<Response>(() => {});
    }
    return Response.json({
      content: "x".repeat(body.n_predict ?? 0),
      timings: {
        prompt_n: Math.ceil(((body as { prompt?: string }).prompt ?? "").length / 4),
        prompt_per_second: Number(process.env.FAKE_PP ?? 1000),
        predicted_n: body.n_predict ?? 0,
        predicted_per_second: Number(process.env.FAKE_TG ?? 50),
        // A repeated raw prompt makes the model copy it: drafts almost all accepted (see server benchmark).
        ...(process.env.FAKE_DRAFT === "1" ? { draft_n: 40, draft_n_accepted: 40 } : {}),
      },
    });
  }
  if (path === "/v1/chat/completions" && req.method === "POST") {
    await needsModel();
    return chat(req);
  }
  if (path === "/slots") {
    await needsModel();
    // FAKE_SLOTS_IDLE=1: the slot is idle, as /metrics says (`requests_processing 0`); busy otherwise.
    return file(process.env.FAKE_SLOTS_IDLE === "1" ? `${dir}/../slots-idle.json` : `${dir}/slots-busy.json`);
  }
  if (path === "/metrics") return file(`${dir}/metrics-after.txt`);
  if (path === "/props") return file(`${dir}/props.json`);
  return new Response("not found", { status: 404 });
});
void runLoadCycle(true);
const ANSWER = [
  "## Simulated reply\n\n",
  "Here is a **list**:\n\n- one\n- two\n- three\n\n",
  "| Flag | Value |\n|---|---|\n| `-ngl` | 99 |\n| `-c` | 40000 |\n\n",
  "```ts\nconst x: number = 42 // comment\nconsole.log(`x = ${x}`)\n```\n\n",
  "Raw HTML stays text: <b>html</b> <script>alert(1)</script>\n\n",
  "A [link](https://github.com/ggml-org/llama.cpp) and some `inline code`.",
];

/** Streamed OpenAI reply: reasoning (if enable_thinking) then Markdown, one chunk every FAKE_CHAT_DELAY_MS. */
async function chat(req: Request): Promise<Response> {
  const body = (await req.json()) as {
    messages?: unknown[];
    stream?: boolean;
    max_tokens?: number;
    chat_template_kwargs?: { enable_thinking?: boolean };
  };
  // Simulated context: ~4 characters per token, FAKE_N_CTX tokens (like llama-server's refusal).
  const nCtx = Number(process.env.FAKE_N_CTX ?? 40192);
  const nPrompt = Math.ceil(JSON.stringify(body.messages ?? []).length / 4);
  if (nPrompt >= nCtx) {
    const message = `request (${nPrompt} tokens) exceeds the available context size (${nCtx} tokens), try increasing it`;
    return Response.json({ error: { code: 400, message, type: "exceed_context_size_error", n_prompt_tokens: nPrompt, n_ctx: nCtx } }, { status: 400 });
  }
  // Non-streamed (server benchmark): a whole reply with its timings.
  if (body.stream !== true) {
    return Response.json({
      choices: [{ index: 0, message: { role: "assistant", content: "x".repeat(body.max_tokens ?? 0) }, finish_reason: "length" }],
      timings: {
        prompt_n: nPrompt,
        prompt_per_second: Number(process.env.FAKE_PP ?? 1000),
        predicted_n: body.max_tokens ?? 0,
        predicted_per_second: Number(process.env.FAKE_TG ?? 50),
        ...(process.env.FAKE_DRAFT === "1" ? { draft_n: 40, draft_n_accepted: 19 } : {}),
      },
    });
  }
  const delay = Number(process.env.FAKE_CHAT_DELAY_MS ?? 60);
  const lines = Number(process.env.FAKE_CHAT_LINES ?? 0);
  const thinking = body.chat_template_kwargs?.enable_thinking !== false;
  const words = (s: string) => s.match(/\S+\s*|\s+/g) ?? [];
  const parts: { content?: string; reasoning_content?: string }[] = [
    ...(thinking ? words("Let me think about the question before answering. ").map((w) => ({ reasoning_content: w })) : []),
    ...ANSWER.flatMap(words).map((w) => ({ content: w })),
    ...Array.from({ length: lines }, (_, i) => ({ content: `\nLine ${i + 1} of a very long reply.` })),
    // FAKE_CHAT_TAIL: a last chunk of content, such as "\n\nAnswer: A" for a graded multiple-choice question.
    ...(process.env.FAKE_CHAT_TAIL === undefined ? [] : [{ content: process.env.FAKE_CHAT_TAIL }]),
  ];
  const enc = new TextEncoder();
  const send = (c: ReadableStreamDefaultController, o: unknown) => c.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
  let cancelled = false;
  return new Response(
    new ReadableStream({
      async start(c) {
        for (const delta of parts) {
          if (cancelled || req.signal.aborted) return;
          send(c, { choices: [{ index: 0, delta }] });
          if (delay > 0) await sleep(delay);
        }
        const n = parts.length;
        send(c, {
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          timings: { prompt_n: 42, prompt_ms: 210, prompt_per_second: 200, predicted_n: n, predicted_ms: n * delay, predicted_per_second: 51.2, cache_n: 0, draft_n: 20, draft_n_accepted: 10 },
        });
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

setTimeout(() => log(`srv  main: server is listening on ${tls === null ? "http" : "https"}://${host}:${port}`), loadMs);

process.on("SIGTERM", () => {
  if (process.env.FAKE_IGNORE_TERM === "1") {
    log("srv  main: ignoring SIGTERM");
    return;
  }
  log("srv  main: shutting down");
  server.closeAllConnections();
  server.close();
  void exit(0);
});

if (process.env.FAKE_EXIT_AFTER_MS) {
  setTimeout(() => process.exit(Number(process.env.FAKE_EXIT_CODE ?? 1)), Number(process.env.FAKE_EXIT_AFTER_MS));
}
setInterval(() => {}, 1 << 30);
