// The events of llama-server's streamed `/v1/chat/completions`, read field by field.
import type { LlamaTimings } from '../chat.ts';
import { type LlamaError, readLlamaError } from './errors.ts';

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
  const [cache_n, draft_n, draft_n_accepted] = [n('cache_n'), n('draft_n'), n('draft_n_accepted')];
  return {
    prompt_n,
    prompt_per_second,
    predicted_n,
    predicted_per_second,
    ...(cache_n === undefined ? {} : { cache_n }),
    ...(draft_n === undefined ? {} : { draft_n }),
    ...(draft_n_accepted === undefined ? {} : { draft_n_accepted }),
  };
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
