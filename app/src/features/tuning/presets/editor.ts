// What the preset editor decides apart from its components: the diagnostics it shows and their summary, where one sits
// in the source, whether Save may run, and what accepting a completion writes.
import type { Compiled, Completion } from '@llama-webui/presets';
import type { Diagnostic, Preset, PresetEvaluation } from '@llama-webui/shared';
import { plural } from '@/lib/format';

/** The id of the toast that says a preset was saved: the next opening of the editor closes it, as it would cover the
 * panel's footer. */
export const SAVED_TOAST = 'preset-saved';

/** The diagnostics counted, for a screen reader: `No problem found.`, `1 error`, `2 errors, 1 warning`. */
export const problemsSummary = (diagnostics: ReadonlyArray<Pick<Diagnostic, 'severity'>>): string => {
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = diagnostics.length - errors;
  const parts = [
    errors > 0 ? `${errors} ${plural(errors, 'error')}` : null,
    warnings > 0 ? `${warnings} ${plural(warnings, 'warning')}` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? 'No problem found.' : parts.join(', ');
};

const sameDiagnostic = (a: Diagnostic, b: Diagnostic) =>
  a.message === b.message && a.line === b.line && a.column === b.column && a.severity === b.severity;

/** The diagnostics the editor shows: the compiler's, then those of the evaluation the compiler did not give, in source order. */
export const shownDiagnostics = ({
  compiled,
  evaluation,
}: {
  readonly compiled: Compiled;
  readonly evaluation: PresetEvaluation | null;
}): ReadonlyArray<Diagnostic> => {
  const added = (evaluation?.diagnostics ?? []).filter((d) => !compiled.diagnostics.some((c) => sameDiagnostic(c, d)));
  if (added.length === 0) return compiled.diagnostics;
  // A stable sort: two diagnostics at one place keep the compiler's first
  return [...compiled.diagnostics, ...added].toSorted((a, b) => a.line - b.line || a.column - b.column);
};

/** The offset of a diagnostic in the source (its line and column are 1-based), as the parser counts: a byte order mark is not part of the first line. */
export const offsetOf = (source: string, d: Pick<Diagnostic, 'line' | 'column'>): number => {
  let start = source.startsWith('﻿') ? 1 : 0;
  for (let line = 1; line < d.line; line++) {
    const end = source.indexOf('\n', start);
    if (end < 0) return source.length;
    start = end + 1;
  }
  return Math.min(start + d.column - 1, source.length);
};

/** Why Save is refused, or null: a shipped preset, no change, an error. */
export const saveBlock = ({
  preset,
  draft,
  compiled,
}: {
  readonly preset: Preset;
  readonly draft: string;
  readonly compiled: Compiled;
}): 'read-only' | 'unchanged' | 'errors' | null => {
  if (preset.origin === 'shipped') return 'read-only';
  if (draft === preset.source) return 'unchanged';
  if (!compiled.ok) return 'errors';
  return null;
};

const WORD_REST = /^[A-Za-z0-9_]*/;

/** The source with `label` in place of the word being typed (the rest of the word after the cursor included), and where the cursor goes. */
export const accept = ({
  source,
  completion,
  label,
}: {
  readonly source: string;
  readonly completion: Completion;
  readonly label: string;
}): { readonly source: string; readonly cursor: number } => {
  const rest = WORD_REST.exec(source.slice(completion.to))?.[0] ?? '';
  return {
    source: source.slice(0, completion.from) + label + source.slice(completion.to + rest.length),
    cursor: completion.from + label.length,
  };
};
