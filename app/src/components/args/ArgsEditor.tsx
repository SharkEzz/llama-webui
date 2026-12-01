import { describeFlag, flagOf, reservedFlag, reservedFlagMessage, unknownFlags } from '@llama-webui/shared';
import { Option } from 'effect';
import { lazy, Suspense, useMemo, useState } from 'react';
import { CodePlaceholder } from '@/components/code/CodePlaceholder';
import { useFlags } from '@/lib/flags';
import { argsDiagnostics } from './argsCode';
import { parseArgs, wordAt } from './argsText';

// CodeMirror is loaded when the field first renders
const ArgsCodeEditor = lazy(() => import('./ArgsCodeEditor').then((m) => ({ default: m.ArgsCodeEditor })));

/** A reserved flag: what a profile may not set. */
const reservedIssue = (arg: string): Option.Option<string> =>
  Option.map(Option.fromUndefinedOr(reservedFlag(arg)), reservedFlagMessage);

interface ArgsEditorProps {
  id?: string;
  'aria-labelledby'?: string;
  value: string;
  onChange: (text: string) => void;
  /** Default 6. */
  rows?: number;
  /** The field keeps `rows` lines and scrolls beyond (a card that must not grow); without it, it grows with its text. */
  fixed?: boolean;
  /** Default: the profile's three-line example. */
  placeholder?: string;
  /** Why an argument is refused. Default: a reserved flag (`reservedFlagMessage`). */
  issue?: (arg: string) => Option.Option<string>;
  /** `false`: no completion, no help, no unknown-flag warning (llama-bench has no catalog). Default `true`. */
  catalog?: boolean;
}

/**
 * Arguments in shell syntax: flag completion at the cursor, help on hover and under the field for the flag at the
 * cursor, refused and unknown flags underlined, Shift+Alt+F one flag per line.
 */
export function ArgsEditor({
  id,
  'aria-labelledby': labelledBy,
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
  const [cursor, setCursor] = useState(0);

  const diagnostics = useMemo(() => argsDiagnostics(value, { catalog, issue }), [value, catalog, issue]);
  const parsed = useMemo(() => parseArgs(value), [value]);
  const at = wordAt(value, Math.min(cursor, value.length));
  const helpFlag = catalog
    ? (flagOf(catalog, at.word) ?? (!at.word.startsWith('-') ? flagOf(catalog, at.previous) : undefined))
    : undefined;

  const problems = useMemo(() => {
    if (!Array.isArray(parsed)) return { refused: [], unknown: [] };
    const refusedArgs = parsed.filter((arg) => Option.isSome(issue(arg)));
    const refused = [...new Set(refusedArgs.flatMap((arg) => Option.toArray(issue(arg))))];
    const refusedFlags = new Set(refusedArgs.map((arg) => arg.split('=')[0]));
    const unknown = catalog ? [...new Set(unknownFlags(catalog, parsed))].filter((f) => !refusedFlags.has(f)) : [];
    return { refused, unknown };
  }, [parsed, catalog, issue]);

  const invalid = !Array.isArray(parsed) || problems.refused.length > 0;

  return (
    <div className="flex flex-col gap-2">
      <Suspense
        fallback={
          <CodePlaceholder value={value} placeholder={placeholder} rows={rows} fixed={fixed} invalid={invalid} />
        }
      >
        <ArgsCodeEditor
          {...(id === undefined ? {} : { id })}
          {...(labelledBy === undefined ? {} : { 'aria-labelledby': labelledBy })}
          value={value}
          onChange={onChange}
          catalog={catalog}
          issue={issue}
          diagnostics={diagnostics}
          rows={rows}
          fixed={fixed}
          placeholder={placeholder}
          aria-invalid={invalid}
          onCursor={setCursor}
        />
      </Suspense>

      {!Array.isArray(parsed) && <p className="text-sm text-destructive">Could not parse: {parsed.error}</p>}
      {problems.refused.map((message) => (
        <p key={message} className="text-sm text-destructive">
          {message}
        </p>
      ))}
      {problems.unknown.length > 0 && (
        <p className="text-sm text-warning">Unknown to this llama-server: {problems.unknown.join(', ')}</p>
      )}
      {helpFlag ? (
        <p className="rounded-md bg-well px-3 py-2 font-mono text-xs leading-5 text-muted-foreground inset-shadow-well">
          {describeFlag(helpFlag)}
        </p>
      ) : catalogError ? (
        <p className="text-xs text-muted-foreground">Flag help unavailable: {catalogError}</p>
      ) : withCatalog ? (
        <p className="text-xs text-muted-foreground">
          Type “-” to see flags; Tab completes, ↑ ↓ then Enter picks; hover a flag for its help.
        </p>
      ) : null}
    </div>
  );
}
