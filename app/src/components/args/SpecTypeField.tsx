import { specTypeChoices } from '@llama-webui/shared';
import { ListChecks } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { useFlags } from '@/lib/flags';
import { specTypeError, toggleSpecType } from './specType';

/**
 * The `--spec-type` of a profile, a run or a sweep: types separated by commas, typed or ticked in the list of the
 * installed llama-server (no list without its `--help`).
 */
export function SpecTypeField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  /** An error from the store or the server; the field shows its own (`specTypeIssue`) first. */
  error?: string | undefined;
}) {
  const { catalog } = useFlags();
  const choices = catalog ? specTypeChoices(catalog) : [];
  const chosen = new Set(value.split(',').map((t) => t.trim()));
  const shown = specTypeError(value) ?? error;
  return (
    <div className="flex flex-col gap-1.5">
      <InputGroup>
        <InputGroupInput
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="draft-mtp,ngram-mod"
          aria-invalid={shown !== undefined}
          className="font-mono text-xs"
          spellCheck={false}
        />
        {choices.length > 0 && (
          <InputGroupAddon align="inline-end">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<InputGroupButton size="icon-xs" />}
                aria-label="Choose speculative decoding types"
              >
                <ListChecks />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                {choices.map((type) => (
                  <DropdownMenuCheckboxItem
                    key={type}
                    checked={chosen.has(type)}
                    onCheckedChange={() => onChange(toggleSpecType(value, type))}
                    className="font-mono text-xs"
                  >
                    {type}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </InputGroupAddon>
        )}
      </InputGroup>
      {shown && <p className="text-sm text-destructive">{shown}</p>}
    </div>
  );
}
