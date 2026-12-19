import { afterEach, describe, expect, test, vi } from 'vitest';
import type { HighlightReply, HighlightRequest } from './highlight';
import { grammarOf, LANGUAGES } from './highlight';
import { render } from './shiki';

type Listener = (event: { readonly data: HighlightReply }) => void;

/** A worker the test answers itself: what the page posted, and the two events it listens to. */
class FakeWorker {
  static last: FakeWorker | undefined;
  readonly posted: Array<HighlightRequest> = [];
  terminated = false;
  readonly url: URL;
  readonly options: { readonly type: string };
  private readonly listeners = new Map<string, Listener>();

  constructor(url: URL, options: { readonly type: string }) {
    this.url = url;
    this.options = options;
    FakeWorker.last = this;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }

  postMessage(request: HighlightRequest): void {
    this.posted.push(request);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(data: HighlightReply): void {
    this.listeners.get('message')?.({ data });
  }

  fail(): void {
    this.listeners.get('error')?.({ data: { id: -1, html: null } });
  }
}

/** The page's module, new for each test (it keeps its worker), with `Worker` replaced by the fake. */
async function page() {
  vi.resetModules();
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.last = undefined;
  return await import('./highlight');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('grammarOf', () => {
  test('maps a block language to its grammar, whatever its case', () => {
    expect(grammarOf('ts')).toBe('typescript');
    expect(grammarOf('SH')).toBe('bash');
    expect(grammarOf('C++')).toBe('cpp');
    expect(grammarOf('yml')).toBe('yaml');
  });

  test('has no grammar for an unknown or missing language', () => {
    expect(grammarOf('brainfuck')).toBeUndefined();
    expect(grammarOf('')).toBeUndefined();
    expect(grammarOf(undefined)).toBeUndefined();
  });

  test('has no grammar for a language named like a property every object has (#104)', () => {
    for (const lang of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(grammarOf(lang)).toBeUndefined();
    }
  });
});

describe('render', () => {
  test('highlights fenced code when Markdown is the first grammar rendered', async () => {
    vi.resetModules();
    const { render: coldRender } = await import('./shiki');
    const html = await coldRender('```python\nprint(12)\n```\n~~~bash\necho "$HOME"\n~~~', 'markdown');
    expect(html).toContain('>print</span>');
    expect(html).toContain('>12</span>');
    expect(html).toContain('>echo</span>');
    expect(html).toContain('>$HOME</span>');
  });

  test('every highlighted language has a grammar that renders (#104)', async () => {
    for (const lang of LANGUAGES) {
      const grammar = grammarOf(lang);
      expect(grammar, lang).toBeDefined();
      const html = await render('x = 1', grammar ?? '');
      expect(html, lang).toContain('<pre class="shiki');
    }
  });

  test('gives both themes as CSS variables and escapes the code', async () => {
    const html = await render('const a = "<b>";', 'typescript');
    expect(html).toContain('--shiki-light:');
    expect(html).toContain('--shiki-dark:');
    expect(html).toContain('&#x3C;b>');
    expect(html).not.toContain('<b>');
  });

  test('gives null for a grammar it does not have', async () => {
    await expect(render('x', 'brainfuck')).resolves.toBeNull();
  });

  test('gives null for a grammar named like a property every object has (#104)', async () => {
    await expect(render('x', 'constructor')).resolves.toBeNull();
    await expect(render('x', '__proto__')).resolves.toBeNull();
  });
});

describe('highlight', () => {
  test('an unknown language stays plain text without starting the worker', async () => {
    const { highlight } = await page();
    await expect(highlight('x', 'brainfuck')).resolves.toBeNull();
    expect(FakeWorker.last).toBeUndefined();
  });

  test('without workers, a block stays plain text', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', undefined);
    const { highlight } = await import('./highlight');
    await expect(highlight('x', 'ts')).resolves.toBeNull();
  });

  test('a blocked worker constructor leaves blocks as plain text without retrying', async () => {
    vi.resetModules();
    let attempts = 0;
    function BlockedWorker(): never {
      attempts++;
      throw new DOMException('Worker blocked', 'SecurityError');
    }
    vi.stubGlobal('Worker', BlockedWorker);
    const { highlight } = await import('./highlight');
    await expect(highlight('a', 'ts')).resolves.toBeNull();
    await expect(highlight('b', 'py')).resolves.toBeNull();
    expect(attempts).toBe(1);
  });

  test('asks one module worker and gives each block its own answer, in any order (#104)', async () => {
    const { highlight } = await page();
    const first = highlight('a', 'ts');
    const second = highlight('b', 'py');
    const worker = FakeWorker.last;
    expect(worker?.options).toEqual({ type: 'module' });
    expect(worker?.url.pathname.endsWith('/highlight.worker.ts')).toBe(true);
    expect(worker?.posted).toEqual([
      { id: 0, code: 'a', grammar: 'typescript' },
      { id: 1, code: 'b', grammar: 'python' },
    ]);
    worker?.reply({ id: 1, html: '<pre>b</pre>' });
    worker?.reply({ id: 0, html: '<pre>a</pre>' });
    await expect(first).resolves.toBe('<pre>a</pre>');
    await expect(second).resolves.toBe('<pre>b</pre>');
    // The same worker for the next block.
    const third = highlight('c', 'ts');
    expect(FakeWorker.last).toBe(worker);
    worker?.reply({ id: 2, html: null });
    await expect(third).resolves.toBeNull();
  });

  test('a worker that fails leaves its blocks, and the next ones, as plain text (#104)', async () => {
    const { highlight } = await page();
    const waiting = highlight('a', 'ts');
    const worker = FakeWorker.last;
    worker?.fail();
    await expect(waiting).resolves.toBeNull();
    expect(worker?.terminated).toBe(true);
    FakeWorker.last = undefined;
    await expect(highlight('b', 'ts')).resolves.toBeNull();
    expect(FakeWorker.last).toBeUndefined();
  });
});
