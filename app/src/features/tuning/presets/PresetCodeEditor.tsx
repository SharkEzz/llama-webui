// Loaded with CodeMirror when a preset field first renders.
import type { Diagnostic } from '@llama-webui/shared';
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { CodeEditor, type CodeEditorHandle } from '@/components/code/CodeEditor';
import { useFlags } from '@/lib/flags';
import { type PresetValues, presetToCode } from './presetCode';
import { formatPreset, presetLanguage, setPresetValues } from './presetLanguage';

/** What the preset editor can do to the field: put the focus in it, format it. */
export interface PresetCodeHandle {
  focus: () => void;
  /** Formats the source as one undoable change; false when there is nothing to do. */
  format: () => boolean;
}

export interface PresetCodeEditorProps {
  id?: string;
  value: string;
  onChange: (source: string) => void;
  diagnostics: ReadonlyArray<Diagnostic>;
  /** What the last evaluation read, for the value a hover shows; none in the import preview. */
  values?: PresetValues | null;
  readOnly?: boolean;
  rows?: number;
  fixed?: boolean;
  maxRows?: number;
  ref?: Ref<PresetCodeHandle>;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/** The code editor with the preset language (what a word is on hover too), the diagnostics in place and a margin. */
export function PresetCodeEditor({
  value,
  onChange,
  diagnostics,
  values = null,
  readOnly = false,
  ref,
  ...field
}: PresetCodeEditorProps) {
  const editor = useRef<CodeEditorHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor.current?.focus(),
      format: () => {
        const view = editor.current?.view();
        return view ? formatPreset(view) : false;
      },
    }),
    [],
  );
  // The help of a pin's or a flag's llama-server flag, on hover and in the completion
  const { catalog } = useFlags();
  const extensions = useMemo(() => presetLanguage(readOnly, catalog), [readOnly, catalog]);
  // What the hover reads when it opens: a new evaluation does not rebuild the language (the editor's view is made by
  // the CodeEditor's own effect, which runs before this one)
  useEffect(() => {
    editor.current?.view()?.dispatch({ effects: setPresetValues.of(values) });
  }, [values]);
  const shown = useMemo(() => presetToCode(value, diagnostics), [value, diagnostics]);
  return (
    <CodeEditor
      {...field}
      ref={editor}
      value={value}
      onChange={onChange}
      extensions={extensions}
      diagnostics={shown}
      readOnly={readOnly}
      gutter
      aria-invalid={diagnostics.some((d) => d.severity === 'error')}
    />
  );
}
