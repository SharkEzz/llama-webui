import type { Diagnostic } from '@codemirror/lint';
import type { CodeDiagnostic } from './ranges';

/** Diagnostics as CodeMirror shows them, kept inside a document of `length` (one computed for an older text never throws). */
export const toCmDiagnostics = (diagnostics: ReadonlyArray<CodeDiagnostic>, length: number): Diagnostic[] =>
  diagnostics.map((d) => {
    const from = Math.min(Math.max(d.from, 0), length);
    return { from, to: Math.min(Math.max(d.to, from), length), severity: d.severity, message: d.message };
  });
