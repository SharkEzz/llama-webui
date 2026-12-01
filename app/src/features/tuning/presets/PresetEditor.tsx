import { compile, formatSource } from '@llama-webui/presets';
import {
  type Diagnostic,
  type Preset,
  PresetInvalid,
  PresetNameTaken,
  PresetNotAllowed,
  type PresetRefusal,
} from '@llama-webui/shared';
import { CircleAlert, CircleX } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { CodeEditorHandle } from '@/components/code/CodeEditor';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { errorMessage } from '@/lib/api';
import { savePreset } from '@/lib/presets';
import { useTuning } from '@/lib/tuning';
import { ContextTree } from './ContextTree';
import { offsetOf, SAVED_TOAST, saveBlock, shownDiagnostics } from './editor';
import { MachinePanel } from './MachinePanel';
import { PresetBadges } from './PresetBadges';
import { PresetCode } from './PresetCode';
import { formatPreset } from './presetLanguage';
import { useEvaluation } from './useEvaluation';

const SAVE_TITLE = {
  'read-only': 'A shipped preset cannot be changed: duplicate it',
  unchanged: 'Nothing changed',
  errors: 'Fix the errors first',
} as const;

interface PresetEditorProps {
  preset: Preset;
  open: boolean;
  onClose: () => void;
  /** A shipped preset: duplicate it and edit the copy. */
  onDuplicate: () => void;
}

/** What Save answered that is not a diagnostic: a taken name, what the allow-list refuses, or any other failure. */
interface SaveProblem {
  readonly message: string;
  readonly refusals: ReadonlyArray<PresetRefusal>;
}

/** A preset's source in a panel over the Tuning page, with what it gives on this machine. */
export function PresetEditor({ preset, open, onClose, onDuplicate }: PresetEditorProps) {
  const shipped = preset.origin === 'shipped';
  const held = preset.origin === 'file';
  const [draft, setDraft] = useState(preset.source);
  const compiled = useMemo(() => compile(draft), [draft]);
  const { evaluation, evaluating, error } = useEvaluation({ source: draft, held });
  const hasModel = useTuning((s) => s.modelPath !== null);
  // What the server answered to the last Save: diagnostics of that very draft, or a problem shown above the footer
  const [refused, setRefused] = useState<{ readonly draft: string; readonly diagnostics: ReadonlyArray<Diagnostic> }>({
    draft: '',
    diagnostics: [],
  });
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const code = useRef<CodeEditorHandle>(null);
  const listId = useId();

  const diagnostics = useMemo(() => {
    const shown = shownDiagnostics({ compiled, evaluation });
    if (refused.draft !== draft) return shown;
    const more = refused.diagnostics.filter(
      (d) => !shown.some((s) => s.message === d.message && s.line === d.line && s.column === d.column),
    );
    return [...shown, ...more].toSorted((a, b) => a.line - b.line || a.column - b.column);
  }, [compiled, evaluation, refused, draft]);
  const block = saveBlock({ preset, draft, compiled });
  const changed = !shipped && draft !== preset.source;

  const leave = () => {
    if (changed) setConfirm(true);
    else onClose();
  };

  const goTo = (d: Diagnostic) => {
    const at = offsetOf(draft, d);
    code.current?.select(at, at + Math.max(d.length, 0));
  };

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await savePreset(preset.slug, draft);
      useTuning.getState().presetEdited(preset.slug);
      toast.success(`Preset “${compiled.name || preset.name}” saved`, { id: SAVED_TOAST });
      onClose();
    } catch (e) {
      if (e instanceof PresetInvalid) setRefused({ draft, diagnostics: e.diagnostics });
      else if (e instanceof PresetNotAllowed) setProblem({ message: e.message, refusals: e.refusals });
      else if (e instanceof PresetNameTaken) setProblem({ message: e.message, refusals: [] });
      // Above the footer, not a toast: a toast would cover Save
      else setProblem({ message: errorMessage(e), refusals: [] });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) leave();
        }}
      >
        <SheetContent
          side="right"
          className="gap-0 data-[side=right]:w-full sm:data-[side=right]:max-w-[min(100vw,84rem)]"
        >
          <SheetHeader className="border-b border-border pr-12">
            <SheetTitle className="flex flex-wrap items-center gap-2">
              {preset.name}
              <PresetBadges preset={preset} />
            </SheetTitle>
            <SheetDescription>
              {shipped
                ? 'A shipped preset: duplicate it to change it.'
                : held
                  ? 'An imported preset: its flags and variables stay held to the allow-list.'
                  : 'Its name and description come from its preset and description lines.'}
            </SheetDescription>
          </SheetHeader>

          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:overflow-hidden">
            <div className="flex min-h-0 flex-col gap-3 p-4 lg:overflow-y-auto">
              <PresetCode
                ref={code}
                value={draft}
                onChange={(source) => {
                  setDraft(source);
                  setProblem(null);
                }}
                diagnostics={diagnostics}
                readOnly={shipped}
                aria-label="Preset source"
                aria-describedby={listId}
              />
              {!shipped && (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    title="Format (Shift+Alt+F)"
                    disabled={formatSource(draft) === draft}
                    onClick={() => {
                      const view = code.current?.view();
                      if (view) formatPreset(view);
                      code.current?.focus();
                    }}
                  >
                    Format
                  </Button>
                </div>
              )}
              <ul id={listId} aria-label="Diagnostics" className="flex flex-col gap-0.5">
                {diagnostics.length === 0 ? (
                  <li className="text-xs text-muted-foreground">No problem found.</li>
                ) : (
                  diagnostics.map((d) => (
                    <li key={`${d.line}:${d.column}:${d.message}`}>
                      <button
                        type="button"
                        onClick={() => goTo(d)}
                        className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        {d.severity === 'error' ? (
                          <CircleX aria-label="Error" className="size-3.5 shrink-0 translate-y-0.5 text-destructive" />
                        ) : (
                          <CircleAlert
                            aria-label="Warning"
                            className="size-3.5 shrink-0 translate-y-0.5 text-warning"
                          />
                        )}
                        <span className="shrink-0 font-mono text-muted-foreground">
                          Ln {d.line}, Col {d.column}
                        </span>
                        <span>{d.message}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
            <aside
              aria-label="On this machine"
              className="flex min-h-0 flex-col gap-4 border-t border-border p-4 lg:overflow-y-auto lg:border-t-0 lg:border-l"
            >
              <h2 className="text-sm font-medium">On this machine</h2>
              <MachinePanel
                compiled={compiled}
                hasModel={hasModel}
                evaluation={evaluation}
                evaluating={evaluating}
                error={error}
                held={held}
              />
              <ContextTree />
            </aside>
          </div>

          {problem && (
            <div role="alert" className="flex flex-col gap-1 border-t border-border px-4 pt-3 text-sm text-destructive">
              <p>{problem.message}</p>
              {problem.refusals.length > 0 && (
                <ul className="list-disc pl-5 text-xs">
                  {problem.refusals.map((r) => (
                    <li key={`${r.kind}:${r.name}`}>{r.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <SheetFooter className="flex-row justify-end border-t border-border">
            {shipped ? (
              <>
                <Button variant="outline" onClick={onClose}>
                  Close
                </Button>
                <Button onClick={onDuplicate}>Duplicate to edit</Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={leave}>
                  Cancel
                </Button>
                <Button
                  disabled={block !== null || saving}
                  title={block === null ? undefined : SAVE_TITLE[block]}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Discard your changes?"
        description="The changes made to this preset since it was opened will be lost."
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        destructive
        onConfirm={onClose}
      />
    </>
  );
}
