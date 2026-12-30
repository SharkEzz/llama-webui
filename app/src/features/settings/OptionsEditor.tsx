import type { CmakeOption, CmakeValues } from '@llama-webui/shared';
import { RotateCcw } from 'lucide-react';
import { useDeferredValue, useId, useMemo, useState } from 'react';
import { FilterChip } from '@/components/FilterChip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useDraft } from '@/lib/useDraft';
import { cn } from '@/lib/utils';
import { isOn, otherValues, shownOptions, useBuildPreset, without, withValue } from './buildOptions';
import { EnvField } from './fields';

const setValues = (values: CmakeValues) => useBuildPreset.setState({ values });

/** The options of a build, searched and changed one by one, and the variables that are none of them. */
export function OptionsEditor({ options }: { options: ReadonlyArray<CmakeOption> }) {
  const values = useBuildPreset((s) => s.values);
  const [text, setText] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [changed, setChanged] = useState(false);
  const searched = useDeferredValue(text);
  const shown = useMemo(
    () => shownOptions(options, { text: searched, advanced, changed, values }),
    [options, searched, advanced, changed, values],
  );
  const others = otherValues(values, options);
  const counts = useMemo(
    () => ({
      advanced: options.filter((o) => o.advanced).length,
      changed: options.filter((o) => Object.hasOwn(values, o.name)).length,
    }),
    [options, values],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          className="min-w-48 flex-1"
          aria-label="Search the options"
          placeholder="Search a name or a description: cuda, vulkan, native…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <FilterChip label="Changed" count={counts.changed} pressed={changed} onClick={() => setChanged(!changed)} />
        <FilterChip
          label="Advanced"
          count={counts.advanced}
          pressed={advanced}
          onClick={() => setAdvanced(!advanced)}
        />
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No option matches.</p>
      ) : (
        <ul className="flex max-h-112 flex-col overflow-y-auto rounded-md border border-border">
          {shown.map((option) => (
            <OptionRow key={option.name} option={option} value={values[option.name]} />
          ))}
        </ul>
      )}
      <EnvField
        id="cmake-others"
        label="Other CMake variables"
        placeholder={'CMAKE_CUDA_ARCHITECTURES=native\nCMAKE_CXX_FLAGS=-march=native'}
        hint="One per line, NAME=value: any variable that is not in the list."
        value={others}
        onCommit={(typed) => {
          const kept = Object.fromEntries(Object.entries(values).filter(([name]) => !Object.hasOwn(others, name)));
          setValues({ ...kept, ...typed });
        }}
      />
    </div>
  );
}

/** One option; a row scrolled out of the list is not laid out (there are over 200). */
function OptionRow({ option, value }: { option: CmakeOption; value: string | undefined }) {
  const { name, help } = option;
  const id = useId();
  const changed = value !== undefined;
  const set = (next: string) => setValues(withValue(useBuildPreset.getState().values, option, next));
  return (
    <li
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border px-3 py-2 [contain-intrinsic-size:auto_none_auto_3.25rem] [content-visibility:auto] last:border-b-0',
        changed && 'bg-accent/40',
      )}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col">
        <label htmlFor={id} className="font-mono text-xs break-all">
          {name}
        </label>
        <span id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
          {changed && <span className="num"> Default: {option.value === '' ? 'empty' : option.value}</span>}
        </span>
      </div>
      <div className="flex items-center gap-1">
        {changed && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Reset ${name}`}
            onClick={() => setValues(without(useBuildPreset.getState().values, name))}
          >
            <RotateCcw />
          </Button>
        )}
        <Control id={id} option={option} value={value ?? option.value} onChange={set} />
      </div>
    </li>
  );
}

interface ControlProps {
  id: string;
  option: CmakeOption;
  value: string;
  onChange: (value: string) => void;
}

function Control({ id, option, value, onChange }: ControlProps) {
  if (option.type === 'BOOL') {
    return (
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={isOn(value)}
        onCheckedChange={(on) => onChange(on ? 'ON' : 'OFF')}
      />
    );
  }
  if (option.choices.length > 0) {
    // A value typed by hand or imported may not be one CMake offers.
    const choices = option.choices.includes(value) ? option.choices : [value, ...option.choices];
    const items = choices.map((choice) => ({ value: choice, label: choice === '' ? 'empty' : choice }));
    return (
      <Select items={items} value={value} onValueChange={(next) => next !== null && onChange(next)}>
        <SelectTrigger id={id} size="sm" className="w-56 font-mono text-xs" aria-describedby={`${id}-help`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  return <TextControl id={id} option={option} value={value} onChange={onChange} />;
}

/** A value typed, taken when the field is left or on Enter. */
function TextControl({ id, value, onChange }: ControlProps) {
  const [draft, setDraft] = useDraft(value);
  const commit = () => draft !== value && onChange(draft);
  return (
    <Input
      id={id}
      className="h-7 w-56 font-mono text-xs"
      aria-describedby={`${id}-help`}
      spellCheck={false}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}
