// Loaded with CodeMirror when a preset field first renders.
import type { Diagnostic } from '@llama-webui/shared';
import { type Ref, useImperativeHandle, useMemo, useRef } from 'react';
import { CodeEditor, type CodeEditorHandle } from '@/components/code/CodeEditor';
import { useFlags } from '@/lib/flags';
import { presetToCode } from './presetCode';
import { formatPreset, presetLanguage } from './presetLanguage';

/** What the preset editor can do to the field: put the focus or a selection in it, format it. */
export interface PresetCodeHandle {
  focus: () => void;
  select: (from: number, to: number) => void;
  /** Formats the source as one undoable change; false when there is nothing to do. */
  format: () => boolean;
}

export interface PresetCodeEditorProps {
  id?: string;
  value: string;
  onChange: (source: string) => void;
  diagnostics: ReadonlyArray<Diagnostic>;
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
  readOnly = false,
  ref,
  ...field
}: PresetCodeEditorProps) {
  const editor = useRef<CodeEditorHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor.current?.focus(),
      select: (from, to) => editor.current?.select(from, to),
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
