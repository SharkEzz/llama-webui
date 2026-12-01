import type { Diagnostic } from '@llama-webui/shared';
import { type Ref, useMemo } from 'react';
import { CodeEditor, type CodeEditorHandle } from '@/components/code/CodeEditor';
import { presetToCode } from './presetCode';
import { presetLanguage } from './presetLanguage';

interface PresetCodeProps {
  id?: string;
  value: string;
  onChange: (source: string) => void;
  diagnostics: ReadonlyArray<Diagnostic>;
  readOnly?: boolean;
  /** With `fixed`, the field keeps this many lines and scrolls beyond. */
  rows?: number;
  ref?: Ref<CodeEditorHandle>;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/**
 * A preset's source: coloured as the language reads it, its diagnostics underlined with a marker in the margin, what
 * may be typed at the cursor in a list (Tab, or the arrows then Enter, picks; Escape closes), Shift+Alt+F formats.
 */
export function PresetCode({
  id,
  value,
  onChange,
  diagnostics,
  readOnly = false,
  rows = 22,
  ref,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: PresetCodeProps) {
  const extensions = useMemo(() => presetLanguage(readOnly), [readOnly]);
  const shown = useMemo(() => presetToCode(value, diagnostics), [value, diagnostics]);
  return (
    <CodeEditor
      {...(ref === undefined ? {} : { ref })}
      {...(id === undefined ? {} : { id })}
      {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
      {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      value={value}
      onChange={onChange}
      extensions={extensions}
      diagnostics={shown}
      readOnly={readOnly}
      rows={rows}
      fixed
      gutter
      aria-invalid={diagnostics.some((d) => d.severity === 'error')}
    />
  );
}
