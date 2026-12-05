import type { DraftType } from '@llama-webui/shared';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { ModelPicker } from '@/features/models/ModelPicker';
import type { PickerKind } from '@/lib/models';

/* The fields of the benchmark form: a text, a path with its picker, a choice among options, and the line under each. */

const DEFAULT = '__default';

export function FieldMessage({ error, hint }: { error?: string | undefined; hint?: string | undefined }) {
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  return hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null;
}

export interface TextFieldProps {
  id: string;
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  value: string;
  onChange: (e: { target: { value: string } }) => void;
}

export function TextField({ id, label, hint, error, value, onChange }: TextFieldProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className="font-mono">
        {label}
      </Label>
      <Input
        id={id}
        value={value}
        onChange={onChange}
        aria-invalid={error ? true : undefined}
        placeholder="default"
        className="font-mono"
      />
      <FieldMessage error={error} hint={hint} />
    </div>
  );
}

export function PathField({
  id,
  label,
  kind,
  hint,
  error,
  value,
  onChange,
  onPick,
}: TextFieldProps & { kind: PickerKind; onPick: (p: string, draftType: DraftType | null) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <InputGroup>
        <InputGroupInput
          id={id}
          value={value}
          onChange={onChange}
          aria-invalid={error ? true : undefined}
          placeholder="/absolute/path/to/model.gguf"
          className="font-mono text-xs"
        />
        <InputGroupAddon align="inline-end">
          <ModelPicker kind={kind} onSelect={onPick} />
        </InputGroupAddon>
      </InputGroup>
      <FieldMessage error={error} hint={hint} />
    </div>
  );
}

export function OptionField(props: {
  label: string;
  options: readonly string[];
  value: string;
  error?: string | undefined;
  onChange: (v: string) => void;
}) {
  const items = [{ value: DEFAULT, label: 'default' }, ...props.options.map((o) => ({ value: o, label: o }))];
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label className="font-mono">{props.label}</Label>
      <Select
        items={items}
        value={props.value || DEFAULT}
        onValueChange={(v) => props.onChange(v && v !== DEFAULT ? v : '')}
      >
        <SelectTrigger
          className="w-full font-mono"
          aria-label={props.label}
          aria-invalid={props.error ? true : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value} className="font-mono">
              {i.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldMessage error={props.error} />
    </div>
  );
}
