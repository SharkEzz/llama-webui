import { lazy, Suspense } from 'react';
import { CodePlaceholder } from '@/components/code/CodePlaceholder';
import { parseEnv } from './argsText';
import { envDiagnostics } from './envCode';

// CodeMirror is loaded when the field first renders
const EnvCodeEditor = lazy(() => import('./EnvCodeEditor').then((m) => ({ default: m.EnvCodeEditor })));

interface EnvEditorProps {
  id?: string;
  'aria-labelledby'?: string;
  value: string;
  onChange: (text: string) => void;
  /** Shown under the field when the text parses. */
  hint: string;
  placeholder?: string;
  /** With a number of lines, the field keeps that height and scrolls beyond; without it, it grows with its text. */
  rows?: number;
}

/** Environment variables, `KEY=value` per line: the parse error under the field, or the hint. */
export function EnvEditor({
  id,
  'aria-labelledby': labelledBy,
  value,
  onChange,
  hint,
  placeholder = 'CUDA_VISIBLE_DEVICES=0,1',
  rows,
}: EnvEditorProps) {
  const parsed = parseEnv(value);
  const size = rows === undefined ? {} : { rows, fixed: true };
  return (
    <>
      <Suspense
        fallback={<CodePlaceholder value={value} placeholder={placeholder} {...size} invalid={'error' in parsed} />}
      >
        <EnvCodeEditor
          {...(id === undefined ? {} : { id })}
          {...(labelledBy === undefined ? {} : { 'aria-labelledby': labelledBy })}
          value={value}
          onChange={onChange}
          diagnostics={envDiagnostics(value)}
          placeholder={placeholder}
          {...size}
          aria-invalid={'error' in parsed}
        />
      </Suspense>
      {'error' in parsed ? (
        <p className="text-sm text-destructive">{parsed.error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </>
  );
}
