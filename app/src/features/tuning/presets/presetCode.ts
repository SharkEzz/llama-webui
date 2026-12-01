// What the code editor shows of a preset, as pure functions of its source.
import type { Diagnostic } from '@llama-webui/shared';
import type { CodeDiagnostic } from '@/components/code/ranges';
import { offsetOf } from './editor';

/** The language's diagnostics at their offsets, each over one character at least (an empty span is a place). */
export const presetToCode = (source: string, diagnostics: ReadonlyArray<Diagnostic>): CodeDiagnostic[] =>
  diagnostics.map((d) => {
    const from = offsetOf(source, d);
    return {
      from,
      to: Math.min(from + Math.max(d.length, 1), source.length),
      severity: d.severity,
      message: d.message,
    };
  });
