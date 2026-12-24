/**
 * HTTP client for llama-server: health probes, the monitoring reads, `/props` and streamed chat completions. Only
 * `fetch` (injectable everywhere, for tests or another transport), so it runs in Node and in browsers.
 */
import {
  type LlamaError,
  LlamaHttpError,
  LlamaReplyError,
  LlamaStreamCutError,
  LlamaStreamError,
  readLlamaError,
} from './errors.ts';
import { type Health, type LlamaRaw, parsePrometheus, parseSlots } from './metrics.ts';
import { SseParser } from './sse.ts';

const PROBE_TIMEOUT_MS = 800;

/**
 * Base URL to reach a llama-server listening on `host`:`port` from this machine. A wildcard address (`0.0.0.0`, `::`)
 * or none means loopback; a specific address (a LAN IP) is used as is, since llama-server then refuses loopback
 * connections (#28). IPv6 addresses get their brackets. `https` for a llama-server started with `--ssl-key-file` and
 * `--ssl-cert-file`, which then refuses plain HTTP.
 */
export function probeUrl(host: string | null | undefined, port: number, o: { https?: boolean } = {}): string {
  const h = (host ?? '').trim().replaceAll(/^\[|\]$/g, '');
  const target = h === '' || h === '0.0.0.0' ? '127.0.0.1' : h === '::' ? '::1' : h;
  return `${o.https ? 'https' : 'http'}://${target.includes(':') ? `[${target}]` : target}:${port}`;
}

/**
 * The status llama-server's /health answers on `host`:`port` (200 once loaded, 503 while loading), or null
 * when nothing answers within 800 ms. Shared by the Supervisor and the benchmark: one rule for "a server is
 * on the port" and one for "it is ready".
 */
export async function probeHealth(
  port: number,
  fetchImpl: typeof fetch = fetch,
  host?: string | null,
): Promise<number | null> {
  try {
    const r = await fetchImpl(`${probeUrl(host, port)}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    await r.body?.cancel().catch(() => {});
    return r.status;
  } catch {
    return null;
  }
}

/**
 * True when the service on the port is a llama-server: its /health answers JSON, `{"status":"ok"}` once loaded or
 * `{"error":{"type":"unavailable_error",…}}` while loading. Any other HTTP service (a web server, another API) is not
 * an external llama-server (#28).
 */
export async function probeLlamaServer(
  port: number,
  fetchImpl: typeof fetch = fetch,
  host?: string | null,
): Promise<boolean> {
  try {
    const r = await fetchImpl(`${probeUrl(host, port)}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const body: unknown = await r.json().catch(() => null);
    return isLlamaHealthBody(body);
  } catch {
    return false;
  }
}

/** Whether a `/health` JSON body is llama-server's: `{"status":…}`, or `{"error":{"type":"unavailable_error"}}` while loading. */
export function isLlamaHealthBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  if ('status' in body && typeof body.status === 'string') return true;
  const error = 'error' in body ? body.error : undefined;
  return typeof error === 'object' && error !== null && 'type' in error && error.type === 'unavailable_error';
}

/** The state a `/health` status says: 200 `ok` (loaded), 503 `loading`, any other `error`. */
export function healthOf(status: number): Health {
  return status === 200 ? 'ok' : status === 503 ? 'loading' : 'error';
}

function get(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<Response> {
  return fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
}

/** One monitoring read of the server at `baseUrl`: `/health`, then `/slots` and `/metrics` once it is loaded. */
export async function fetchLlama(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 800): Promise<LlamaRaw> {
  const at = Date.now();
  let health: Health;
  try {
    const r = await get(`${baseUrl}/health`, fetchImpl, timeoutMs);
    health = healthOf(r.status);
    await r.body?.cancel().catch(() => {});
  } catch {
    return { at, health: 'down', slots: null, metrics: null };
  }
  if (health !== 'ok') return { at, health, slots: null, metrics: null };
  const [slots, metrics] = await Promise.all([
    get(`${baseUrl}/slots`, fetchImpl, timeoutMs)
      .then((r) => r.json())
      .then(parseSlots)
      .catch(() => null),
    get(`${baseUrl}/metrics`, fetchImpl, timeoutMs)
      .then((r) => r.text())
      .then(parsePrometheus)
      .catch(() => null),
  ]);
  return { at, health, slots, metrics };
}

export interface RequestOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * The server's `/props` (model, context, chat template, default generation settings…) as it sends it. Throws
 * `LlamaHttpError` on an HTTP error, `LlamaReplyError` when the reply is not JSON, and the `fetch` error when nothing
 * answers (2 s by default).
 */
export async function fetchProps(baseUrl: string, o: RequestOptions & { timeoutMs?: number } = {}): Promise<unknown> {
  const signal = o.signal ?? AbortSignal.timeout(o.timeoutMs ?? 2000);
  const r = await (o.fetch ?? fetch)(`${baseUrl}/props`, { signal });
  if (!r.ok) throw new LlamaHttpError(r.status, await r.text().catch(() => ''));
  return r.json().catch(() => {
    throw new LlamaReplyError('the reply is not JSON');
  });
}

/** The `timings` llama-server adds to a completion (the last chunk of a stream). */
export interface LlamaTimings {
  prompt_n: number;
  prompt_per_second: number;
  predicted_n: number;
  predicted_per_second: number;
  cache_n?: number;
  draft_n?: number;
  draft_n_accepted?: number;
}

/**
 * One event of a streamed `/v1/chat/completions`, as far as llama-server fills it. A choice's `finish_reason` (`stop`,
 * `length`, ...) is null until the last chunk of the choice, which may carry no `delta`.
 */
export interface ChatCompletionChunk {
  choices?: {
    delta?: { content?: string | null; reasoning_content?: string | null };
    finish_reason?: string | null;
  }[];
  timings?: LlamaTimings;
  error?: LlamaError;
}

/** A field of `v`, read as it is written; undefined when `v` is not an object. */
const field = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, key) : undefined;

/** The `timings` of an event, when its four counts are numbers; the optional ones kept when they are. */
function readTimings(t: unknown): LlamaTimings | undefined {
  const n = (key: keyof LlamaTimings) => {
    const x = field(t, key);
    return typeof x === 'number' ? x : undefined;
  };
  const [prompt_n, prompt_per_second, predicted_n, predicted_per_second] = [
    n('prompt_n'),
    n('prompt_per_second'),
    n('predicted_n'),
    n('predicted_per_second'),
  ];
  if (prompt_n === undefined || prompt_per_second === undefined) return undefined;
  if (predicted_n === undefined || predicted_per_second === undefined) return undefined;
  const out: LlamaTimings = { prompt_n, prompt_per_second, predicted_n, predicted_per_second };
  const [cache_n, draft_n, draft_n_accepted] = [n('cache_n'), n('draft_n'), n('draft_n_accepted')];
  if (cache_n !== undefined) out.cache_n = cache_n;
  if (draft_n !== undefined) out.draft_n = draft_n;
  if (draft_n_accepted !== undefined) out.draft_n_accepted = draft_n_accepted;
  return out;
}

type Choice = NonNullable<ChatCompletionChunk['choices']>[number];
type Delta = NonNullable<Choice['delta']>;

/**
 * An event as a chunk, field by field: a field of another type is left out, the others are kept (the text of a
 * delta survives a `timings` that is not one). The `error` is read apart (`readChatEvent`).
 */
export function readChatChunk(v: unknown): ChatCompletionChunk {
  const choice = (c: unknown): Choice => {
    const out: Choice = {};
    const finish = field(c, 'finish_reason');
    const delta = field(c, 'delta');
    if (typeof delta === 'object' && delta !== null) {
      const d: Delta = {};
      const [content, reasoning] = [field(delta, 'content'), field(delta, 'reasoning_content')];
      if (typeof content === 'string' || content === null) d.content = content;
      if (typeof reasoning === 'string' || reasoning === null) d.reasoning_content = reasoning;
      out.delta = d;
    }
    if (typeof finish === 'string' || finish === null) out.finish_reason = finish;
    return out;
  };
  const out: ChatCompletionChunk = {};
  const choices = field(v, 'choices');
  if (Array.isArray(choices)) out.choices = choices.map(choice);
  const timings = readTimings(field(v, 'timings'));
  if (timings) out.timings = timings;
  return out;
}

/** What one event of a streamed `/v1/chat/completions` says: the end (`[DONE]`), the stream's error, or a chunk. */
export type ChatStreamEvent =
  | { type: 'done' }
  | { type: 'error'; error: LlamaError }
  | { type: 'chunk'; chunk: ChatCompletionChunk };

/**
 * The `data` of one event of a streamed `/v1/chat/completions`, read: `[DONE]` ends the stream, an `error` field is the
 * stream's error (its fields read by `readLlamaError`), any other JSON a chunk (`readChatChunk`); null when the data
 * is not JSON (the event is skipped).
 */
export function readChatEvent(data: string): ChatStreamEvent | null {
  if (data === '[DONE]') return { type: 'done' };
  let j: unknown;
  try {
    j = JSON.parse(data);
  } catch {
    return null;
  }
  const error = field(j, 'error');
  return error ? { type: 'error', error: readLlamaError(error) } : { type: 'chunk', chunk: readChatChunk(j) };
}

/**
 * Streams `/v1/chat/completions` (`body` is sent as is, with `stream: true`): yields each chunk until `[DONE]`, read
 * field by field (a field of another type is left out; an event that is not JSON is skipped).
 * Throws the `fetch` error when the server cannot be reached, `LlamaHttpError` when it refuses the request,
 * `LlamaStreamError` on an event with an `error` (its fields read the same way), `LlamaReplyError` when the body is
 * not bytes, and `LlamaStreamCutError` when the stream ends or breaks before `[DONE]`.
 * Aborting `signal` stops the request; leaving the loop before `[DONE]` cancels the stream.
 */
export async function* streamChatCompletion(
  baseUrl: string,
  body: Record<string, unknown>,
  o: RequestOptions = {},
): AsyncGenerator<ChatCompletionChunk, void, undefined> {
  const res = await (o.fetch ?? fetch)(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, stream: true }),
    ...(o.signal ? { signal: o.signal } : {}),
  });
  if (!res.ok || !res.body) throw new LlamaHttpError(res.status, await res.text().catch(() => ''));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let finished = false;
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (cause) {
        throw new LlamaStreamCutError('the stream broke', { cause });
      }
      if (chunk.done) throw new LlamaStreamCutError('the stream ended before [DONE]');
      // A fetch body's chunks are bytes (its stream is typed `any` under Node's types)
      if (!(chunk.value instanceof Uint8Array)) throw new LlamaReplyError('the stream is not bytes');
      for (const ev of parser.push(decoder.decode(chunk.value, { stream: true }))) {
        const event = readChatEvent(ev.data);
        if (event === null) continue;
        if (event.type === 'done') {
          finished = true;
          return;
        }
        if (event.type === 'error') throw new LlamaStreamError(event.error);
        yield event.chunk;
      }
    }
  } finally {
    // Left early (a break, an error): stop the transfer. After [DONE] the server ends the response itself.
    if (!finished) reader.cancel().catch(() => {});
  }
}
