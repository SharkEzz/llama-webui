import { type FlagCatalog, flagOf } from '@llama-webui/shared';
import type { RefObject } from 'react';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { type EditorHint, suggestionHelp } from './argsEditorLook';

interface FlagSuggestionsProps {
  suggestions: string[];
  active: number;
  catalog: FlagCatalog | null;
  listRef: RefObject<HTMLDivElement | null>;
  onActive: (index: number) => void;
  onAccept: (name: string) => void;
}

/** The flags the word under the cursor starts, each with its value and its help, under the field. */
export function FlagSuggestions({ suggestions, active, catalog, listRef, onActive, onAccept }: FlagSuggestionsProps) {
  return (
    <Command
      shouldFilter={false}
      loop
      value={suggestions[active] ?? ''}
      onValueChange={(v) => {
        const i = suggestions.indexOf(v);
        if (i >= 0) onActive(i);
      }}
      // keep focus in the textarea while clicking a suggestion
      onMouseDown={(e) => e.preventDefault()}
      className="absolute inset-x-0 top-full z-20 mt-1 h-auto rounded-lg! border border-border shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur)"
    >
      <CommandList ref={listRef} aria-label="Suggested flags">
        {suggestions.map((name) => {
          const flag = catalog ? flagOf(catalog, name) : undefined;
          return (
            <CommandItem
              key={name}
              value={name}
              onSelect={() => onAccept(name)}
              className="items-baseline gap-3 [&>svg:last-child]:hidden"
            >
              <span className="shrink-0 font-mono text-xs">
                {name}
                {flag?.value && <span className="text-muted-foreground"> {flag.value}</span>}
              </span>
              <span className="truncate text-xs text-muted-foreground">{flag && suggestionHelp(flag.help)}</span>
            </CommandItem>
          );
        })}
      </CommandList>
    </Command>
  );
}

interface ArgsMessagesProps {
  parseError: string | null;
  refused: string[];
  unknown: string[];
  hint: EditorHint | null;
}

/** Under the field: why the text does not parse, the refused arguments, the unknown flags, then the hint. */
export function ArgsMessages({ parseError, refused, unknown, hint }: ArgsMessagesProps) {
  return (
    <>
      {parseError !== null && <p className="text-sm text-destructive">Could not parse: {parseError}</p>}
      {refused.map((message) => (
        <p key={message} className="text-sm text-destructive">
          {message}
        </p>
      ))}
      {unknown.length > 0 && <p className="text-sm text-warning">Unknown to this llama-server: {unknown.join(', ')}</p>}
      {unknown.some((flag) => flag.endsWith('=')) && (
        <p className="text-sm text-warning">llama-server takes a value after a space, not after “=”.</p>
      )}
      {/* One slot, as before the split: the node is kept when the hint changes kind. */}
      {hint?.kind === 'flag' ? (
        <p className="rounded-md bg-well px-3 py-2 font-mono text-xs leading-5 text-muted-foreground inset-shadow-well">
          {hint.text}
        </p>
      ) : hint?.kind === 'unavailable' ? (
        <p className="text-xs text-muted-foreground">Flag help unavailable: {hint.error}</p>
      ) : hint?.kind === 'usage' ? (
        <p className="text-xs text-muted-foreground">Type “-” to see flags; Tab completes, ↑ ↓ then Enter picks.</p>
      ) : null}
    </>
  );
}
