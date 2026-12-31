import type { ReactNode } from 'react';
import { formatEnv, parseEnv } from '@/components/args/argsText';
import { highlightEnv } from '@/components/args/highlight';
import { CodeTextarea } from '@/components/CodeTextarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { formatBytes } from '@/lib/format';
import { gpuShown, type SettingsChange } from '@/lib/settings';
import { useDraft } from '@/lib/useDraft';

/**
 * Environment variables, `KEY=value` per line, committed on blur when they parse and changed. After a refused value, the
 * saved one is committed too, which clears the error.
 */
export function EnvField(props: {
  id: string;
  label?: string;
  placeholder?: string;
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
      {props.label && <Label htmlFor={props.id}>{props.label}</Label>}
      <CodeTextarea
        id={props.id}
        aria-label={props.label ?? 'Environment variables'}
        value={draft}
        onChange={setDraft}
        onBlur={() => {
          if (!('error' in parsed) && (formatEnv(parsed) !== saved || props.error)) props.onCommit(parsed);
        }}
        highlight={highlightEnv}
        placeholder={props.placeholder ?? 'CUDA_VISIBLE_DEVICES=0,1\nGGML_CUDA_P2P=1'}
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

/**
 * Text setting committed on blur or Enter, only when it changed or replaces a refused value (which clears its error);
 * `secret` hides what is typed.
 */
export function TextField(props: {
  id: string;
  label: string;
  hint?: ReactNode;
  value: string;
  error?: string | undefined;
  inputMode?: 'numeric' | undefined;
  placeholder?: string | undefined;
  secret?: boolean;
  onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useDraft(props.value);
  const commit = () => {
    if (draft.trim() !== props.value || props.error) props.onCommit(draft.trim());
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type={props.secret ? 'password' : 'text'}
        // A browser ignores `off` on a password field, and would fill in a saved login.
        autoComplete={props.secret ? 'new-password' : undefined}
        value={draft}
        inputMode={props.inputMode}
        placeholder={props.placeholder}
        className="font-mono"
        aria-invalid={Boolean(props.error)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      {props.error ? (
        <p className="text-xs text-destructive">{props.error}</p>
      ) : (
        props.hint && <p className="text-xs text-muted-foreground">{props.hint}</p>
      )}
    </div>
  );
}

export function SwitchRow(props: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={props.id}>{props.label}</Label>
        {props.hint && <p className="text-xs text-muted-foreground">{props.hint}</p>}
      </div>
      <Switch id={props.id} checked={props.checked} onCheckedChange={props.onChange} />
    </div>
  );
}

/** One switch per GPU: a hidden card is no longer read (hiddenGpus setting, by bus id). */
export function GpuSwitches({
  gpus,
  hidden,
  onChange,
}: {
  gpus: readonly { busId: string; name: string; vramTotalBytes: number }[];
  hidden: readonly string[];
  onChange: (change: SettingsChange) => void;
}) {
  return gpus.map((g) => (
    <SwitchRow
      key={g.busId}
      id={`gpu-${g.busId}`}
      label={g.name}
      hint={`${g.busId}${g.vramTotalBytes > 0 ? `, ${formatBytes(g.vramTotalBytes, 0)}` : ''}`}
      checked={!hidden.includes(g.busId)}
      onChange={(on) => onChange(gpuShown(g.busId, on))}
    />
  ));
}
