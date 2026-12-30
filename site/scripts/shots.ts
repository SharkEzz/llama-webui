/**
 * Screens of the app captured for the website (see screenshots.ts). Each shot is taken in dark and light.
 * `prepare` puts the page in the state to show (open a sheet, type in an editor…); keep it deterministic.
 *
 * Shots tagged `live` need a generation running (pnpm demo-seed generate) and are captured on their own:
 *   pnpm screenshots --live
 * Shots tagged `manual` are only captured when named (their state can't be recreated once the demo is seeded).
 */
import type { Page } from 'puppeteer-core';

export interface Shot {
  /** Output base name: public/screenshots/<name>-<theme>.webp */
  name: string;
  /** App route, e.g. "/". */
  path: string;
  /** Text that must be visible before capturing. */
  readyText?: string;
  /** Text that must have disappeared before capturing (spinners, "Checking..."). */
  goneText?: string;
  prepare?: (page: Page) => Promise<void>;
  /** Extra settle time after `prepare` (charts, animations). */
  delayMs?: number;
  /** Needs a generation in progress. */
  live?: boolean;
  /** Captured with motion on, for a page whose reduced-motion drawing is a fallback (Topology: streaks, not dashes). */
  motion?: boolean;
  /**
   * Captured in a larger window, of the same shape as the others (the image has their size): a page laid out by the
   * room it has (Topology: its side column at the right).
   */
  viewport?: { width: number; height: number };
  /** Only captured when named on the command line. */
  manual?: boolean;
}

const byText = (text: string) => `::-p-text(${JSON.stringify(text)})`;

/**
 * Clicks through the DOM (element.click()) rather than at mouse coordinates: the app scrolls inside its main column,
 * so coordinate clicks can land on another element after a scroll.
 */
async function click(page: Page, selector: string) {
  const el = await page.waitForSelector(selector, { visible: true, timeout: 15_000 });
  // Text selectors can match an inner node (even an icon's SVG): click the interactive ancestor.
  await el?.evaluate((e) => {
    const target = e.closest('button, a, label, input, [role="checkbox"], [role="tab"], [role="radio"]') ?? e;
    // An SVG element has no click(): the call fails, as it did when the element was cast
    if (!(target instanceof HTMLElement)) throw new Error(`no clickable element at ${target.tagName}`);
    target.click();
  });
}

/**
 * The app scrolls inside its main column, not the window: bring the visible element whose own text is exactly `text`
 * (or starts with it) to the top of its scroll container. Waits first, so the page's own auto-scroll (chat) is done.
 */
async function scrollTo(page: Page, text: string, block: 'start' | 'center' | 'end' = 'start') {
  await new Promise((r) => setTimeout(r, 1500));
  await page.waitForFunction(
    (t, b) => {
      const matches = [...document.querySelectorAll<HTMLElement>('body *')].filter(
        (e) => e.childElementCount === 0 && e.offsetParent !== null && e.textContent.trim().startsWith(t),
      );
      matches[0]?.scrollIntoView({ block: b as ScrollLogicalPosition });
      return matches.length > 0;
    },
    { timeout: 15_000 },
    text,
    block,
  );
}

/**
 * Clicks the button whose visible text is exactly `label` (more reliable than ::-p-text, which can match icons).
 * `selector` narrows the search when another button has the same text: a sidebar group and a tab, for example.
 */
async function clickButton(page: Page, label: string, selector = 'button') {
  await page.waitForFunction(
    (text, among) => {
      const button = [...document.querySelectorAll<HTMLElement>(among)].find((b) => b.textContent.trim() === text);
      button?.click();
      return Boolean(button);
    },
    { timeout: 15_000 },
    label,
    selector,
  );
}

/** Base UI selects ignore synthetic clicks on their options: pick with the keyboard instead. */
async function selectOption(page: Page, trigger: string, option: string) {
  await page.focus(trigger);
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('[role="option"]', { visible: true });
  for (let i = 0; i < 30; i++) {
    const highlighted = await page.evaluate(
      () => document.querySelector('[role="option"][data-highlighted]')?.textContent ?? '',
    );
    if (highlighted === option) break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  await page.waitForSelector('[role="option"]', { hidden: true });
}

/** Opens the llama.cpp tab of the Settings, whose name ends with the number of commits its build is behind. */
async function openLlamaCpp(page: Page) {
  await click(page, '::-p-xpath(//*[@role="tab"][starts-with(normalize-space(.), "llama.cpp")])');
  await page.waitForSelector(byText('Build requirements'), { timeout: 15_000 });
  await page.waitForSelector(byText('Use this build'), { timeout: 15_000 });
}

async function scrollMainToBottom(page: Page) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.exec(getComputedStyle(el).overflowY)) {
        el.scrollTop = el.scrollHeight;
      }
    }
  });
}

/** Wide enough for the Topology page to keep its column at the right of both views. */
const TOPOLOGY_VIEWPORT = { width: 1920, height: 1200 };

/**
 * The ids of the newest `n` finished MMLU-Pro runs, newest first. The Quality shots open only those: a GPQA run's
 * questions must never reach a capture. Fewer than `n`: an error, so a shot fails rather than show another run.
 */
export function mmluProRuns(
  runs: ReadonlyArray<{ readonly id: number; readonly benchmark: string; readonly status: string }>,
  n: number,
): number[] {
  const ids = runs.filter((r) => r.benchmark === 'mmlu-pro' && r.status === 'done').map((r) => r.id);
  if (ids.length < n) throw new Error(`${n} finished MMLU-Pro runs needed: run pnpm demo-seed quality first`);
  return ids.slice(0, n);
}

/** Opens a page of the app on the newest `n` finished MMLU-Pro runs of the instance (newest first). */
async function openOnMmluPro(page: Page, n: number, path: (ids: number[]) => string) {
  const runs = await page.evaluate(async () => {
    const body: unknown = await (await fetch('/api/quality/runs')).json();
    const list: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'runs') : null;
    const rows: ReadonlyArray<unknown> = Array.isArray(list) ? list : [];
    const field = (row: unknown, key: string): unknown =>
      typeof row === 'object' && row !== null ? Reflect.get(row, key) : undefined;
    return rows.map((row) => ({
      id: Number(field(row, 'id')),
      benchmark: String(field(row, 'benchmark')),
      status: String(field(row, 'status')),
    }));
  });
  await page.goto(new URL(path(mmluProRuns(runs, n)), page.url()).href);
}

export const SHOTS: Shot[] = [
  // Captured on the empty demo instance, before `demo-seed.ts setup`.
  { name: 'setup', path: '/setup', readyText: 'Welcome to llama-webui', goneText: 'Checking…', manual: true },
  { name: 'dashboard', path: '/', readyText: 'Generation (tok/s)', live: true, delayMs: 4000 },
  { name: 'system', path: '/system', readyText: 'NVIDIA GeForce RTX 5070 Ti', live: true, delayMs: 4000 },
  // The browser keeps the chosen view from one shot to the next: each one picks its own.
  {
    name: 'topology',
    path: '/topology',
    readyText: 'Generating',
    prepare: (page) => clickButton(page, 'Cards'),
    live: true,
    motion: true,
    viewport: TOPOLOGY_VIEWPORT,
    delayMs: 6000,
  },
  {
    name: 'topology-board',
    path: '/topology',
    readyText: 'Generating',
    prepare: (page) => clickButton(page, 'Board'),
    live: true,
    motion: true,
    viewport: TOPOLOGY_VIEWPORT,
    delayMs: 6000,
  },
  { name: 'memory', path: '/memory', readyText: 'Follow a token', live: true, delayMs: 3000 },
  { name: 'server', path: '/server', readyText: 'Effective command' },
  {
    name: 'profiles',
    path: '/profiles',
    readyText: 'Qwen3.8 27B · chat (MTP)',
    prepare: async (page) => {
      // The first profile (27B) is selected on load.
      await page.waitForFunction(() => {
        const area = [...document.querySelectorAll('textarea')].find((t) => t.value.includes('--spec-type'));
        area?.focus();
        area?.setSelectionRange(area.value.length, area.value.length);
        return Boolean(area);
      });
      await page.keyboard.type('\n--f', { delay: 60 });
      await page.waitForSelector('[cmdk-item]');
    },
  },
  { name: 'models', path: '/models', readyText: 'Qwen3.8-27B' },
  {
    name: 'models-hf',
    path: '/models',
    // The panel is the subject and lists the Hub: the shot does not wait for a model of the demo on disk.
    readyText: 'Models',
    prepare: async (page) => {
      await clickButton(page, 'Download');
      const search = await page.waitForSelector('input[placeholder^="Search GGUF models"]');
      await search?.type('unsloth/Qwen3.8-27B-GGUF');
      await page.keyboard.press('Enter');
      await page.waitForSelector(byText('UD-Q4_K_XL'), { timeout: 30_000 });
    },
    delayMs: 1500,
  },
  {
    name: 'chat',
    path: '/chat/1',
    readyText: 'Tensor split for two GPUs',
    prepare: (page) => scrollTo(page, 'I have two GPUs'),
  },
  { name: 'chat-stats', path: '/chat/1', readyText: 'Tensor split for two GPUs', prepare: scrollMainToBottom },
  { name: 'benchmark', path: '/bench', readyText: 'History', prepare: (page) => scrollTo(page, 'History') },
  {
    name: 'benchmark-compare',
    path: '/bench',
    readyText: 'History',
    prepare: async (page) => {
      await click(page, '[aria-label="Select run #2 for comparison"]');
      await click(page, '[aria-label="Select run #3 for comparison"]');
      await clickButton(page, 'Compare (2)');
      await page.waitForSelector(byText('Comparing 2 runs'));
    },
  },
  // The Quality pages, on the MMLU-Pro runs of `demo-seed quality` (mmluProRuns: never a GPQA run, its questions stay private).
  { name: 'quality', path: '/quality', readyText: 'History' },
  {
    name: 'quality-run',
    path: '/quality',
    readyText: 'History',
    prepare: async (page) => {
      // The newest MMLU-Pro run, on its first wrong answer.
      await openOnMmluPro(page, 1, ([id]) => `/quality/runs/${id}`);
      await page.waitForSelector(byText('What produced it'));
      await click(page, `[aria-label="Filter by outcome"] ${byText('Wrong')}`);
      await page.waitForSelector(byText('Raw'), { timeout: 15_000 });
      await scrollTo(page, 'Questions');
    },
    delayMs: 1000,
  },
  {
    name: 'quality-compare',
    path: '/quality',
    readyText: 'History',
    prepare: async (page) => {
      // The two newest MMLU-Pro runs, the older as A.
      await openOnMmluPro(page, 2, ([newer, older]) => `/quality/compare?a=${older}&b=${newer}`);
      await page.waitForSelector(byText('Verdict'));
      await page.waitForSelector(byText('Raw'), { timeout: 15_000 });
    },
    delayMs: 1000,
  },
  {
    name: 'tuning',
    path: '/tuning',
    readyText: 'Recommendation',
    prepare: async (page) => {
      await selectOption(page, '[aria-label="Starting profile"]', 'Qwen3.8 Flash-Next · 70 GB MoE');
      // Loading the profile resets the preset: wait for its recommendation before picking one.
      await page.waitForSelector(byText('CUDA0,CUDA1,ROCm0'), { timeout: 30_000 });
      await page.waitForFunction(
        () => {
          const label = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('100 GB model'));
          const radio = label?.querySelector('input');
          if (radio && !radio.checked) radio.click();
          return radio?.checked;
        },
        { polling: 500, timeout: 15_000 },
      );
      await scrollTo(page, 'Recommendation');
    },
    delayMs: 2500,
  },
  {
    name: 'tuning-sweep',
    path: '/tuning?sweep=1',
    readyText: 'Exploration (llama-bench)',
    prepare: (page) => scrollTo(page, 'Exploration (llama-bench)', 'center'),
  },
  { name: 'logs', path: '/logs', readyText: 'Auto-follow' },
  { name: 'settings', path: '/settings', readyText: 'Run setup again' },
  {
    name: 'settings-monitoring',
    path: '/settings',
    readyText: 'Run setup again',
    prepare: (page) => clickButton(page, 'Monitoring', '[role="tab"]'),
  },
  // The llama.cpp tab, once `demo-seed builds` ran on the instance.
  {
    name: 'settings-llama-cpp',
    path: '/settings',
    readyText: 'Run setup again',
    prepare: async (page) => {
      // The browser keeps the CMake options of the next shot from one theme to the other: start without any.
      await page.evaluate(() => localStorage.removeItem('llama-webui:llama-build'));
      await page.reload();
      await openLlamaCpp(page);
    },
  },
  {
    name: 'settings-llama-cpp-options',
    path: '/settings',
    readyText: 'Run setup again',
    prepare: async (page) => {
      await openLlamaCpp(page);
      await clickButton(page, 'CMake options');
      // CMake is asked for them the first time.
      await page.waitForSelector(byText('as CMake lists them on this machine'), { timeout: 60_000 });
      await clickButton(page, 'Use the options of my build');
      await page.waitForSelector('[aria-label="Options changed"]', { timeout: 15_000 });
      // Its notification covers the page for a few seconds.
      await page.waitForSelector('[data-sonner-toast]', { timeout: 15_000 });
      await page.waitForSelector('[data-sonner-toast]', { hidden: true, timeout: 15_000 });
      // The last line above the Build card.
      await scrollTo(page, 'About 3 GiB', 'start');
    },
  },
  {
    name: 'settings-llama-cpp-builds',
    path: '/settings',
    readyText: 'Run setup again',
    prepare: async (page) => {
      await openLlamaCpp(page);
      await scrollTo(page, 'Last build', 'start');
    },
  },
];
