// The preset field; CodeMirror is loaded when it first renders.
import { lazy, Suspense } from 'react';
import { CodePlaceholder } from '@/components/code/CodePlaceholder';
import type { PresetCodeEditorProps } from './PresetCodeEditor';

export type { PresetCodeHandle } from './PresetCodeEditor';

const PresetCodeEditor = lazy(() => import('./PresetCodeEditor').then((m) => ({ default: m.PresetCodeEditor })));

interface PresetCodeProps extends Omit<PresetCodeEditorProps, 'rows' | 'fixed' | 'maxRows'> {
  /** The field keeps this many lines and scrolls beyond. Default 22. */
  rows?: number;
  /** In place of `rows`: the field grows with the source up to this many lines, then scrolls. */
  maxRows?: number;
}

/**
 * A preset's source: coloured as the language reads it, its diagnostics underlined with a marker in the margin, what
 * may be typed at the cursor in a list (Tab, or the arrows then Enter, picks; Escape closes), Shift+Alt+F formats.
 * Until CodeMirror has loaded, the source stands uncoloured in the same box.
 */
export function PresetCode({ rows = 22, maxRows, ...props }: PresetCodeProps) {
  const size = maxRows === undefined ? { rows, fixed: true } : { maxRows };
  const invalid = props.diagnostics.some((d) => d.severity === 'error');
  return (
    <Suspense fallback={<CodePlaceholder value={props.value} {...size} invalid={invalid} />}>
      <PresetCodeEditor {...props} {...size} />
    </Suspense>
  );
}
