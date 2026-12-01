// Apart from the other settings fields, which the setup checklist imports: it brings the code editor, loaded when the
// field first renders.
import { lazy, type ReactNode, Suspense } from 'react';
import { formatEnv, parseEnv } from '@/components/args/argsText';
import { envDiagnostics } from '@/components/args/envCode';
import { CodePlaceholder } from '@/components/code/CodePlaceholder';
import { useDraft } from '@/lib/useDraft';

// CodeMirror is loaded when the field first renders
const EnvCodeEditor = lazy(() => import('@/components/args/EnvCodeEditor').then((m) => ({ default: m.EnvCodeEditor })));

const PLACEHOLDER = 'CUDA_VISIBLE_DEVICES=0,1\nGGML_CUDA_P2P=1';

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
      <Suspense fallback={<CodePlaceholder value={draft} placeholder={PLACEHOLDER} invalid={Boolean(error)} />}>
        <EnvCodeEditor
          id={props.id}
          aria-label="Environment variables"
          value={draft}
          onChange={setDraft}
          onBlur={() => {
            if (!('error' in parsed) && formatEnv(parsed) !== saved) props.onCommit(parsed);
          }}
          diagnostics={envDiagnostics(draft)}
          placeholder={PLACEHOLDER}
          aria-invalid={Boolean(error)}
        />
      </Suspense>
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      )}
    </div>
  );
}
