import { createHighlighterCore, type DynamicImportLanguageRegistration, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/** The grammars shiki can load, by id: each one is a chunk of its own, loaded the first time a block needs it. */
const GRAMMARS: ReadonlyMap<string, DynamicImportLanguageRegistration> = new Map([
  ['typescript', () => import('shiki/langs/typescript.mjs')],
  ['tsx', () => import('shiki/langs/tsx.mjs')],
  ['javascript', () => import('shiki/langs/javascript.mjs')],
  ['jsx', () => import('shiki/langs/jsx.mjs')],
  ['json', () => import('shiki/langs/json.mjs')],
  ['bash', () => import('shiki/langs/bash.mjs')],
  ['python', () => import('shiki/langs/python.mjs')],
  ['rust', () => import('shiki/langs/rust.mjs')],
  ['go', () => import('shiki/langs/go.mjs')],
  ['c', () => import('shiki/langs/c.mjs')],
  ['cpp', () => import('shiki/langs/cpp.mjs')],
  ['html', () => import('shiki/langs/html.mjs')],
  ['css', () => import('shiki/langs/css.mjs')],
  ['sql', () => import('shiki/langs/sql.mjs')],
  ['yaml', () => import('shiki/langs/yaml.mjs')],
  ['toml', () => import('shiki/langs/toml.mjs')],
  ['markdown', () => import('shiki/langs/markdown.mjs')],
  ['diff', () => import('shiki/langs/diff.mjs')],
]);

let instance: Promise<HighlighterCore> | null = null;
const loading = new Map<string, Promise<void>>();

/** The highlighter with the two themes and no grammar yet. */
function highlighter(): Promise<HighlighterCore> {
  instance ??= createHighlighterCore({
    themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return instance;
}

/** Shiki leaves Markdown's fenced languages unloaded unless we register them explicitly. */
async function register(h: HighlighterCore, grammar: DynamicImportLanguageRegistration): Promise<void> {
  const { default: languages } = await grammar();
  const embedded = languages.flatMap((language) => language.embeddedLangsLazy ?? []);
  const loaders = embedded.flatMap((name) => {
    const loader = GRAMMARS.get(name === 'shellscript' ? 'bash' : name);
    return typeof loader === 'function' ? [loader] : [];
  });
  await h.loadLanguage(...loaders, languages);
}

/** Shares the first load of a grammar across concurrent blocks. */
function load(h: HighlighterCore, id: string, grammar: DynamicImportLanguageRegistration): Promise<void> {
  let pending = loading.get(id);
  if (pending === undefined) {
    pending = register(h, grammar);
    loading.set(id, pending);
  }
  return pending;
}

/**
 * Highlighted HTML of `code` in the grammar `id` (light and dark themes as CSS variables, picked by index.css from
 * the .dark class), or null for a grammar shiki does not have here.
 */
export async function render(code: string, id: string): Promise<string | null> {
  const grammar = GRAMMARS.get(id);
  if (typeof grammar !== 'function') return null;
  const h = await highlighter();
  await load(h, id, grammar);
  return h.codeToHtml(code, { lang: id, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false });
}
