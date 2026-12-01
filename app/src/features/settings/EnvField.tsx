// Apart from the other settings fields: it carries the code editor, which the setup checklist (it imports those fields)
// must not load.
import type { ReactNode } from 'react';
import { formatEnv, parseEnv } from '@/components/args/argsText';
import { ENV_CODE, envDiagnostics } from '@/components/args/envCode';
import { CodeEditor } from '@/components/code/CodeEditor';
import { useDraft } from '@/lib/useDraft';

/** Environment variables, `KEY=value` per line, committed on blur when they parse and changed. */
export function EnvField(props: {
  id: string;
  hint: ReactNode;
  value: Record<string, string>;
  error?: string | undefined;
  onCommit: (env: Record<string, string>) => void;
}) {
  const saved = formatEnv(props.value);
  const [draft, setDraft] = useDraft(saved);
  const parsed = parseEnv(draft);
  const error = 'error' in parsed ? parsed.error : props.error;
  return (
    <div className="flex flex-col gap-1.5">
      <CodeEditor
        id={props.id}
        aria-label="Environment variables"
        value={draft}
        onChange={setDraft}
        onBlur={() => {
          if (!('error' in parsed) && formatEnv(parsed) !== saved) props.onCommit(parsed);
        }}
        extensions={ENV_CODE}
        diagnostics={envDiagnostics(draft)}
        placeholder={'CUDA_VISIBLE_DEVICES=0,1\nGGML_CUDA_P2P=1'}
        aria-invalid={Boolean(error)}
      />
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      )}
    </div>
  );
}
