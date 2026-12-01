import type { Preset } from '@llama-webui/shared';
import { Code, Copy, Download, EllipsisVertical, Pencil, Target, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage } from '@/lib/api';
import { duplicatePreset, removePreset, usePresets } from '@/lib/presets';
import { useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';
import { SAVED_TOAST } from './presets/editor';
import { ImportPreset } from './presets/ImportPreset';
import { PresetBadges } from './presets/PresetBadges';
import { PresetEditor } from './presets/PresetEditor';

/** The goal behind the recommendation and the sweep ranking: every preset, shipped or made here. */
export function PresetPicker() {
  const preset = useTuning((s) => s.preset);
  const presets = usePresets((s) => s.presets);
  const loaded = usePresets((s) => s.loaded);
  // Per-instance group name: two mounted PresetPickers do not share their radios.
  const group = useId();
  // The preset in the editor; `session` gives each opening a fresh draft, `open` lets the panel close with its animation
  const [editing, setEditing] = useState<{ slug: string; session: number; open: boolean } | null>(null);
  const edit = (slug: string) => {
    // The panel's footer sits where the toast of the last save shows
    toast.dismiss(SAVED_TOAST);
    setEditing((e) => ({ slug, session: (e?.session ?? 0) + 1, open: true }));
  };
  const inEditor = editing && presets.find((p) => p.slug === editing.slug);
  /** Duplicate a preset, then open the copy in the editor. */
  const duplicateToEdit = (slug: string) =>
    void duplicate(slug).then((copy) => {
      if (copy) edit(copy.slug);
    });
  return (
    <GlassCard title="Preset" icon={Target} actions={<ImportPreset />}>
      {loaded && (
        <div role="radiogroup" aria-label="Preset" className="flex flex-col gap-1">
          {presets.map((p) => {
            const active = p.slug === preset;
            return (
              <div
                key={p.slug}
                className={cn(
                  'flex items-start gap-1 rounded-lg border transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
                  active ? 'border-primary/40 bg-accent text-accent-foreground' : 'border-transparent hover:bg-muted',
                )}
              >
                {/* Native (hidden) radios: Tab enters the group, arrows switch presets. */}
                <label className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 px-3 py-2 text-left">
                  <input
                    type="radio"
                    name={group}
                    className="sr-only"
                    checked={active}
                    onChange={() => useTuning.getState().setPreset(p.slug)}
                  />
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    {p.name}
                    <PresetBadges preset={p} />
                  </span>
                  {p.description && <span className="text-xs text-muted-foreground">{p.description}</span>}
                </label>
                <PresetMenu preset={p} onEdit={() => edit(p.slug)} onDuplicate={() => duplicateToEdit(p.slug)} />
              </div>
            );
          })}
        </div>
      )}
      {editing && inEditor && (
        <PresetEditor
          key={`${editing.slug}:${editing.session}`}
          preset={inEditor}
          open={editing.open}
          onClose={() => setEditing({ ...editing, open: false })}
          onDuplicate={() => duplicateToEdit(inEditor.slug)}
        />
      )}
    </GlassCard>
  );
}

/** A copy of a preset, selected on the page; null when it failed (a toast says why). */
const duplicate = (slug: string) =>
  duplicatePreset(slug).then(
    (copy) => {
      useTuning.getState().setPreset(copy.slug);
      return copy;
    },
    (e: unknown) => {
      toast.error(errorMessage(e));
      return null;
    },
  );

/** Edit or view, duplicate (the copy opens in the editor), export and delete one preset. */
function PresetMenu({ preset, onEdit, onDuplicate }: { preset: Preset; onEdit: () => void; onDuplicate: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const shipped = preset.origin === 'shipped';
  const remove = () =>
    removePreset(preset.slug).then(
      () => void toast.success(`Preset “${preset.name}” deleted`),
      (e: unknown) => void toast.error(errorMessage(e)),
    );
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-xs" className="mt-2 mr-1.5" />}
          aria-label={`Actions for ${preset.name}`}
        >
          <EllipsisVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onClick={onEdit}>
            {shipped ? (
              <>
                <Code /> View source
              </>
            ) : (
              <>
                <Pencil /> Edit
              </>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onDuplicate}>
            <Copy /> Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem
            nativeButton={false}
            render={<a href={`/api/tuning/presets/${preset.slug}/export`} download />}
          >
            <Download /> Export
          </DropdownMenuItem>
          {!shipped && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
                <Trash2 /> Delete…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete “${preset.name}”?`}
        description="The preset will be permanently deleted. Export it first if you want to keep it. Sweeps that used it keep their ranking."
        confirmLabel="Delete"
        destructive
        onConfirm={remove}
      />
    </>
  );
}
