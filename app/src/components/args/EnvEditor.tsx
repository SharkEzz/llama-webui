import { CodeEditor } from '@/components/code/CodeEditor';
import { parseEnv } from './argsText';
import { ENV_CODE, envDiagnostics } from './envCode';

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
  return (
    <>
      <CodeEditor
        {...(id === undefined ? {} : { id })}
        {...(labelledBy === undefined ? {} : { 'aria-labelledby': labelledBy })}
        value={value}
        onChange={onChange}
        extensions={ENV_CODE}
        diagnostics={envDiagnostics(value)}
        placeholder={placeholder}
        {...(rows === undefined ? {} : { rows, fixed: true })}
        aria-invalid={'error' in parsed}
      />
      {'error' in parsed ? (
        <p className="text-sm text-destructive">{parsed.error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </>
  );
}
