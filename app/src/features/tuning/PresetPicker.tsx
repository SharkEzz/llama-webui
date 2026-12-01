import type { Preset } from '@llama-webui/shared';
import { Code, Copy, Download, EllipsisVertical, Pencil, Target, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage } from '@/lib/api';
import { badgesOf, duplicatePreset, type PresetBadge, removePreset, usePresets } from '@/lib/presets';
import { useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';

const BADGE: Record<PresetBadge, { label: string; title: string; className: string }> = {
  dynamic: {
    label: 'dynamic',
    title: 'Reads the machine or the model: what it sets changes with them',
    className: 'border-primary/40 text-primary',
  },
  imported: { label: 'imported', title: 'Imported from a file', className: '' },
  invalid: {
    label: 'invalid',
    title: 'Its source has an error: it cannot be used until it is fixed',
    className: 'border-destructive/40 text-destructive',
  },
};

/** The goal behind the recommendation and the sweep ranking: every preset, shipped or made here. */
export function PresetPicker() {
  const preset = useTuning((s) => s.preset);
  const presets = usePresets((s) => s.presets);
  const loaded = usePresets((s) => s.loaded);
  // Per-instance group name: two mounted PresetPickers do not share their radios.
  const group = useId();
  return (
    <GlassCard title="Preset" icon={Target}>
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
                    {badgesOf(p).map((b) => (
                      <Badge key={b} variant="outline" title={BADGE[b].title} className={BADGE[b].className}>
                        {BADGE[b].label}
                      </Badge>
                    ))}
                  </span>
                  {p.description && <span className="text-xs text-muted-foreground">{p.description}</span>}
                </label>
                <PresetMenu preset={p} />
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}

/** Edit or view, duplicate, export and delete one preset. */
function PresetMenu({ preset }: { preset: Preset }) {
  const [confirm, setConfirm] = useState(false);
  const shipped = preset.origin === 'shipped';
  const duplicate = () =>
    duplicatePreset(preset.slug).then(
      (copy) => useTuning.getState().setPreset(copy.slug),
      (e: unknown) => void toast.error(errorMessage(e)),
    );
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
          {/* The editor comes with the next part of the work */}
          <DropdownMenuItem disabled>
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
          <DropdownMenuItem onClick={() => void duplicate()}>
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
