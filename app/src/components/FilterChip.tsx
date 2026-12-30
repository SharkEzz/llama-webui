import { formatInt } from '@/lib/format';
import { cn } from '@/lib/utils';

/** A chip of a filter, with its count. */
export function FilterChip({
  pressed,
  onClick,
  label,
  count,
  dot,
}: {
  pressed: boolean;
  onClick: () => void;
  label: string;
  count: number;
  dot?: string | undefined;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'flex items-center gap-1.5 rounded-md border px-2 py-0.5 num text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        pressed
          ? 'border-primary/50 bg-accent text-accent-foreground'
          : 'border-border bg-well text-muted-foreground hover:bg-muted',
      )}
    >
      {dot && <span className={cn('size-1.5 rounded-full', dot)} aria-hidden="true" />}
      {label} <span className="font-medium text-foreground">{formatInt(count)}</span>
    </button>
  );
}
