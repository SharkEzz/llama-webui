import type { PresetMachine } from '@llama-webui/shared';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { call, errorMessage } from '@/lib/api';
import { useTuning } from '@/lib/tuning';

const isList = (v: unknown): v is ReadonlyArray<unknown> => Array.isArray(v);
const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A value as a tree: a record's fields, a list's length then its items, else the value. */
function Node({ name, value }: { name: string; value: unknown }) {
  if (isList(value) && value.some((v) => typeof v === 'object' && v !== null))
    return (
      <li>
        <span className="text-muted-foreground">{name}</span>{' '}
        <span className="text-faint-foreground">({value.length})</span>
        <ul className="ml-4 border-l border-border pl-3">
          {value.map((v, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- the place in the list is what names the item
            <Node key={i} name={String(i)} value={v} />
          ))}
        </ul>
      </li>
    );
  if (isRecord(value))
    return (
      <li>
        <span className="text-muted-foreground">{name}</span>
        <ul className="ml-4 border-l border-border pl-3">
          {Object.entries(value).map(([k, v]) => (
            <Node key={k} name={k} value={v} />
          ))}
        </ul>
      </li>
    );
  if (isList(value)) return <Values name={name} values={value} />;
  return (
    <li className="wrap-break-word">
      <span className="text-muted-foreground">{name}</span>{' '}
      {typeof value === 'string' ? JSON.stringify(value) : String(value)}
    </li>
  );
}

/** Past this many values, a list shows its first ones and a button for the rest (a CPU has about 150 flags). */
const FOLDED = 12;

/** A list of plain values on one line, its length first; a long one folded. */
function Values({ name, values }: { name: string; values: ReadonlyArray<unknown> }) {
  const [all, setAll] = useState(false);
  const folded = !all && values.length > FOLDED;
  return (
    <li className="wrap-break-word">
      <span className="text-muted-foreground">{name}</span>{' '}
      <span className="text-faint-foreground">({values.length})</span>{' '}
      {(folded ? values.slice(0, FOLDED) : values).map(String).join(', ')}
      {folded && (
        <>
          {', '}
          <button
            type="button"
            onClick={() => setAll(true)}
            className="rounded-sm text-primary hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {values.length - FOLDED} more
          </button>
        </>
      )}
    </li>
  );
}

/** "What a preset reads here": the context of this machine and the Tuning page's model, closed at first. */
export function ContextTree() {
  const modelPath = useTuning((s) => s.modelPath);
  const mmprojPath = useTuning((s) => s.mmprojPath);
  const draftPath = useTuning((s) => s.draftPath);
  const [context, setContext] = useState<{ machine: PresetMachine } | { error: string } | null>(null);

  useEffect(() => {
    if (!modelPath) return;
    let cancelled = false;
    call((api) =>
      api.presets.context({
        query: {
          model: modelPath,
          ...(mmprojPath ? { mmproj: mmprojPath } : {}),
          ...(draftPath ? { draft: draftPath } : {}),
        },
      }),
    ).then(
      (machine) => {
        if (!cancelled) setContext({ machine });
      },
      (e: unknown) => {
        if (!cancelled) setContext({ error: errorMessage(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [modelPath, mmprojPath, draftPath]);

  if (!modelPath) return null;
  return (
    <Collapsible className="flex flex-col gap-2">
      <CollapsibleTrigger className="group flex items-center gap-1 self-start text-xs font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground">
        <ChevronRight className="size-3.5 transition-transform group-data-panel-open:rotate-90" />
        What a preset reads here
      </CollapsibleTrigger>
      <CollapsibleContent>
        {context === null ? (
          <p className="text-xs text-muted-foreground">Reading…</p>
        ) : 'error' in context ? (
          <p className="text-xs text-destructive">{context.error}</p>
        ) : (
          <ul className="flex flex-col gap-0.5 font-mono text-xs">
            {Object.entries(context.machine).map(([k, v]) => (
              <Node key={k} name={k} value={v} />
            ))}
            <li className="text-muted-foreground">
              estimate: what the estimate chose, after the objective and the pins
            </li>
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
