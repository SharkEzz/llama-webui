/// <reference types="vite/types/importMeta.d.ts" />
// The reference programs of `testdata/`, read by Vite's `import.meta.glob` (the tests run in Vitest): no Node API in
// a package that runs in the browser.

/** `name` (the file name without its folder and extension) → content. */
const byName = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replaceAll(/^.*\/|\.[^.]*$/g, ''), text]));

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
