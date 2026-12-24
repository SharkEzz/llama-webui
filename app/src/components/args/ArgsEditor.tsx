import { type ArgIssue, flagSuggestions } from '@llama-webui/shared';
import { Option } from 'effect';
import { useMemo, useRef, useState } from 'react';
import { CodeTextarea } from '@/components/CodeTextarea';
import { useFlags } from '@/lib/flags';
import {
  acceptFlag,
  argsProblems,
  editorHint,
  flagUnderCursor,
  keyAction,
  pickSuggestion,
  reservedIssue,
  stepActive,
  tracksCursor,
} from './argsEditorLook';
import { ArgsMessages, FlagSuggestions } from './ArgsEditorParts';
import { parseArgs, wordAt } from './argsText';
import { highlightArgs } from './highlight';
import { useListAria } from './useListAria';

interface ArgsEditorProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Default 6. */
  rows?: number;
  /** The field keeps `rows` lines and scrolls beyond (a card that must not grow); without it, it grows with its text. */
  fixed?: boolean;
  /** Default: the profile's three-line example. */
  placeholder?: string;
  /** Why an argument is refused. Default: a reserved flag (`reservedFlagMessage`). */
  issue?: ArgIssue;
  /** `false`: no completion, no help, no unknown-flag warning (llama-bench has no catalog). Default `true`. */
  catalog?: boolean;
}

/** Arguments in shell syntax, with flag autocompletion, help for the flag under the cursor, and warnings. */
export function ArgsEditor({
  id,
  value,
  onChange,
  rows = 6,
  fixed = false,
  placeholder = '-c 32768\n-ngl 99\n-fa on',
  issue = reservedIssue,
  catalog: withCatalog = true,
}: ArgsEditorProps) {
  const flags = useFlags();
  const catalog = withCatalog ? flags.catalog : null;
  const catalogError = withCatalog ? flags.error : null;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [active, setActive] = useState(0);
  // Enter only completes after picking with the arrows; otherwise it keeps its role (new line). Never rendered: a ref.
  const navigated = useRef(false);
  const [dismissed, setDismissed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseArgs(value), [value]);
  const at = wordAt(value, cursor);
  const suggestions = catalog && !dismissed ? flagSuggestions(catalog, at.word) : [];
  const hint = editorHint(flagUnderCursor(catalog, at), catalogError, withCatalog);

  const problems = useMemo(() => argsProblems(parsed, catalog, issue), [parsed, catalog, issue]);

  const accept = (name: string) => {
    const { text, cursor: pos } = acceptFlag(value, at, name);
    onChange(text);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(pos, pos);
      setCursor(pos);
    });
    setActive(0);
    navigated.current = false;
  };

  const open = suggestions.length > 0;
  useListAria(ref, listRef, open, active);

  const track = () => setCursor(ref.current?.selectionStart ?? 0);

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <CodeTextarea
          id={id}
          ref={ref}
          value={value}
          highlight={(t) => highlightArgs(t, { catalog, refused: (arg) => Option.isSome(issue({ arg })) })}
          rows={rows}
          fixed={fixed}
          placeholder={placeholder}
          aria-invalid={!Array.isArray(parsed) || problems.refused.length > 0}
          // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props, jsx-a11y/prefer-tag-over-role -- aria-controls is written by useListAria, from the id cmdk gives its list; an <input> holds one line, a <select> no free text
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          onChange={(text, el) => {
            onChange(text);
            setCursor(el.selectionStart);
            setDismissed(false);
            setActive(0);
            navigated.current = false;
          }}
          onSelect={track}
          onClick={track}
          onKeyUp={(e) => {
            if (tracksCursor(e.key)) track();
          }}
          onBlur={() => setDismissed(true)}
          onFocus={() => setDismissed(false)}
          onKeyDown={(e) => {
            const action = keyAction(e.key, suggestions.length, navigated.current, e.nativeEvent.isComposing);
            if (action === null) return;
            if (action === 'next' || action === 'previous') {
              setActive((a) => stepActive(a, action, suggestions.length));
              navigated.current = true;
            } else if (action === 'accept') accept(pickSuggestion(suggestions, active));
            else setDismissed(true);
            e.preventDefault();
          }}
        />
        {open && (
          <FlagSuggestions
            suggestions={suggestions}
            active={active}
            catalog={catalog}
            listRef={listRef}
            onActive={setActive}
            onAccept={accept}
          />
        )}
      </div>

      <ArgsMessages
        parseError={Array.isArray(parsed) ? null : parsed.error}
        refused={problems.refused}
        unknown={problems.unknown}
        hint={hint}
      />
    </div>
  );
}
