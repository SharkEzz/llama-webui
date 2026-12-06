import type { QualityItemStatus } from '@llama-webui/shared';

/** The outcomes in the order the pages list them. */
export const OUTCOMES: ReadonlyArray<QualityItemStatus> = ['correct', 'wrong', 'unparsed', 'truncated', 'error'];

/** How each outcome is named and coloured: the colour always comes with its name, never alone. */
export const OUTCOME_LOOK: Record<QualityItemStatus, { label: string; dot: string; text: string }> = {
  correct: { label: 'Correct', dot: 'bg-tone-teal', text: 'text-tone-teal' },
  wrong: { label: 'Wrong', dot: 'bg-tone-rose', text: 'text-tone-rose' },
  unparsed: { label: 'Unparsed', dot: 'bg-tone-amber', text: 'text-tone-amber' },
  truncated: { label: 'Truncated', dot: 'bg-tone-amber/55', text: 'text-tone-amber' },
  error: { label: 'Errors', dot: 'bg-muted-foreground', text: 'text-muted-foreground' },
};
