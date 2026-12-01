/// <reference types="vite/types/importMeta.d.ts" />
// The reference programs of `testdata/`, read by Vite's `import.meta.glob` (the tests run in Vitest): no Node API in
// a package that runs in the browser.
import type { Diagnostic } from '@llama-webui/shared';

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

/** A preset that pins, emits a flag and a variable and sweeps, most of them under a guard. */
export const PINS = `preset "x"
pin sm = tensor when count(gpus) > 1
pin t = cpu.physicalCores
pin ngl = all when count(gpus) == 0
flag "--jinja" when has("--jinja")
flag "--numa" = "distribute" when cpu.numaNodes > 1
flag "--threads-batch" = cpu.logicalThreads
env "GGML_CUDA_P2P" = 1 when all(gpus where backend == "CUDA" map p2p ?? false)
env "NOTE" = model.arch
sweep ub = [512, 2048] when estimate.ok`;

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

/** A diagnostic as an expected file writes it: an error `[line, column, message]`, a warning with `"warning"` after. */
export type Expected = readonly [number, number, string] | readonly [number, number, string, 'warning'];

export const expectedOf = (d: Diagnostic): Expected =>
  d.severity === 'warning' ? [d.line, d.column, d.message, 'warning'] : [d.line, d.column, d.message];

/** The programs of `testdata/check/`, each with the diagnostics it gives (`<name>.expected.json`). */
export const CHECK = byName(
  import.meta.glob<string>('../testdata/check/*.preset', { query: '?raw', import: 'default', eager: true }),
);
export const CHECK_EXPECTED = byName(
  import.meta.glob<{ readonly diagnostics: ReadonlyArray<Expected> }>('../testdata/check/*.expected.json', {
    import: 'default',
    eager: true,
  }),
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
