/// <reference types="vite/types/importMeta.d.ts" />
// The reference programs of `testdata/`, read by Vite's `import.meta.glob` (the tests run in Vitest): no Node API in
// a package that runs in the browser.

/** `name` (the file name without its folder and extensions) → content. */
const byName = <A>(files: Record<string, A>): Record<string, A> =>
  Object.fromEntries(Object.entries(files).map(([path, content]) => [path.replaceAll(/^.*\/|\..*$/g, ''), content]));

/** The programs of `testdata/syntax/`. */
export const SYNTAX = byName(
  import.meta.glob<string>('../testdata/syntax/*.preset', { query: '?raw', import: 'default', eager: true }),
);

/** The diagnostics `errors.preset` gives: `[line, column, message]` in order. */
export const SYNTAX_ERRORS =
  Object.values(
    import.meta.glob<ReadonlyArray<readonly [number, number, string]>>('../testdata/syntax/errors.diagnostics.json', {
      import: 'default',
      eager: true,
    }),
  )[0] ?? [];

/** The example of the plan: a preset that reads the machine, the estimate and the run. */
export const EXAMPLE = SYNTAX.example ?? '';

const SPANS = new Set(['span', 'opSpan', 'nameSpan', 'fieldSpan']);

/** A value without the places of its nodes (`span`, `opSpan`, `nameSpan`, `fieldSpan`): two parses compare equal. */
export const withoutSpans = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutSpans);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SPANS.has(key))
      .map(([key, v]) => [key, withoutSpans(v)]),
  );
};

/** The programs of `testdata/check/`, each with the diagnostics it gives (`<name>.expected.json`). */
export const CHECK = byName(
  import.meta.glob<string>('../testdata/check/*.preset', { query: '?raw', import: 'default', eager: true }),
);
export const CHECK_EXPECTED = byName(
  import.meta.glob<{ readonly diagnostics: ReadonlyArray<readonly [number, number, string]> }>(
    '../testdata/check/*.expected.json',
    { import: 'default', eager: true },
  ),
);

/** The programs of `testdata/resolve/`, and what each resolves to on `CONTEXT` (`<name>.expected.json`): the
 * objective, the space and the score, or the diagnostics. The shipped presets and the example have an expected file
 * only. */
export const RESOLVE = byName(
  import.meta.glob<string>('../testdata/resolve/*.preset', { query: '?raw', import: 'default', eager: true }),
);
export const RESOLVE_EXPECTED = byName(
  import.meta.glob<unknown>('../testdata/resolve/*.expected.json', { import: 'default', eager: true }),
);
