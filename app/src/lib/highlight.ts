/** Markdown block language → shiki grammar; a missing language stays plain text. */
const ALIASES: ReadonlyMap<string, string> = new Map([
  ['ts', 'typescript'],
  ['typescript', 'typescript'],
  ['tsx', 'tsx'],
  ['js', 'javascript'],
  ['javascript', 'javascript'],
  ['jsx', 'jsx'],
  ['json', 'json'],
  ['bash', 'bash'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['zsh', 'bash'],
  ['console', 'bash'],
  ['python', 'python'],
  ['py', 'python'],
  ['rust', 'rust'],
  ['rs', 'rust'],
  ['go', 'go'],
  ['c', 'c'],
  ['h', 'c'],
  ['cpp', 'cpp'],
  ['c++', 'cpp'],
  ['html', 'html'],
  ['css', 'css'],
  ['sql', 'sql'],
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['toml', 'toml'],
  ['markdown', 'markdown'],
  ['md', 'markdown'],
  ['diff', 'diff'],
]);

/** Every Markdown block language that is highlighted. */
export const LANGUAGES: ReadonlyArray<string> = [...ALIASES.keys()];

/** The grammar of a Markdown block language, undefined when it has none. */
export function grammarOf(lang: string | undefined): string | undefined {
  return lang ? ALIASES.get(lang.toLowerCase()) : undefined;
}

/** A block to highlight, sent to the worker. */
export interface HighlightRequest {
  readonly id: number;
  readonly code: string;
  readonly grammar: string;
}

/** The worker's answer: the HTML, or null when the block stays plain text. */
export interface HighlightReply {
  readonly id: number;
  readonly html: string | null;
}

let worker: Worker | null = null;
/** The worker failed (it could not load, or threw): every block stays plain text from then on. */
let broken = false;
let next = 0;
const pending = new Map<number, (html: string | null) => void>();

/** Ends every block waiting for the worker as plain text. */
function settleAll(): void {
  for (const resolve of pending.values()) resolve(null);
  pending.clear();
}

function start(): Worker {
  const created = new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' });
  created.addEventListener('message', (event: MessageEvent<HighlightReply>) => {
    const resolve = pending.get(event.data.id);
    pending.delete(event.data.id);
    resolve?.(event.data.html);
  });
  created.addEventListener('error', () => {
    broken = true;
    created.terminate();
    worker = null;
    settleAll();
  });
  return created;
}

/**
 * Highlighted HTML (light and dark themes as CSS variables, picked by index.css from the .dark class), or null for an
 * unknown language or when highlighting is not available. shiki runs in a worker: the page never waits for it (#104).
 */
export function highlight(code: string, lang: string | undefined): Promise<string | null> {
  const grammar = grammarOf(lang);
  if (grammar === undefined || broken || typeof Worker === 'undefined') return Promise.resolve(null);
  try {
    worker ??= start();
  } catch {
    broken = true;
    return Promise.resolve(null);
  }
  const id = next++;
  const target = worker;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage takes no origin
    target.postMessage({ id, code, grammar } satisfies HighlightRequest);
  });
}
