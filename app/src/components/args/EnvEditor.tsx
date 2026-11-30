import { CodeTextarea } from '@/components/CodeTextarea';
import { parseEnv } from './argsText';
import { highlightEnv } from './highlight';

interface EnvEditorProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Shown under the field when the text parses. */
  hint: string;
  placeholder?: string;
}

/** Environment variables, `KEY=value` per line: the parse error under the field, or the hint. */
export function EnvEditor({ id, value, onChange, hint, placeholder = 'CUDA_VISIBLE_DEVICES=0,1' }: EnvEditorProps) {
  const parsed = parseEnv(value);
  return (
    <>
      <CodeTextarea
        id={id}
        value={value}
        onChange={onChange}
        highlight={highlightEnv}
        placeholder={placeholder}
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
