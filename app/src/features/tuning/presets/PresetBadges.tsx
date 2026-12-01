import type { Preset } from '@llama-webui/shared';
import { Badge } from '@/components/ui/badge';
import { badgesOf, type PresetBadge } from '@/lib/presets';

const BADGE: Record<PresetBadge, { label: string; title: string; className: string }> = {
  dynamic: {
    label: 'dynamic',
    title: 'Reads the machine or the model: what it sets changes with them',
    className: 'border-primary/40 text-primary',
  },
  imported: { label: 'imported', title: 'Imported from a file or a URL', className: '' },
  invalid: {
    label: 'invalid',
    title: 'Its source has an error: it cannot be used until it is fixed',
    className: 'border-destructive/40 text-destructive',
  },
};

/** What the picker and the editor say of a preset: dynamic, imported, invalid. */
export function PresetBadges({ preset }: { preset: Preset }) {
  return badgesOf(preset).map((b) => (
    <Badge key={b} variant="outline" title={BADGE[b].title} className={BADGE[b].className}>
      {BADGE[b].label}
    </Badge>
  ));
}
