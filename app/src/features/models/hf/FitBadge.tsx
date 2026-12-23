import type { VramFit } from '@llama-webui/shared';
import { TONE_VAR, type Tone } from '@/components/glass/tones';
import { Badge } from '@/components/ui/badge';

const FIT: Record<VramFit, { label: string; tone: Tone; title: string }> = {
  fits: { label: 'Fits in VRAM', tone: 'teal', title: 'At most 85% of the VRAM' },
  tight: {
    label: 'Tight',
    tone: 'amber',
    title: '85–100% of the VRAM: little room left for the compute buffers',
  },
  offload: { label: 'Partial offload', tone: 'rose', title: 'Larger than the VRAM: part of the model stays in RAM' },
};

/** Whether a size fits in the VRAM of the visible GPUs, as a colored badge. */
export function FitBadge({ fit }: { fit: VramFit }) {
  const f = FIT[fit];
  return (
    <Badge
      variant="outline"
      title={f.title}
      style={{ color: TONE_VAR[f.tone], borderColor: `color-mix(in oklab, ${TONE_VAR[f.tone]} 40%, transparent)` }}
    >
      {f.label}
    </Badge>
  );
}
