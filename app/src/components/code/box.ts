import { cn } from '@/lib/utils';

/** The code field's box: the editor's, and its placeholder's while the editor loads. */
export const codeBox = (className?: string) =>
  cn(
    'flex w-full flex-col rounded-lg border border-input bg-well font-mono text-xs leading-5 text-foreground inset-shadow-well transition-colors',
    'focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50',
    'data-invalid:border-destructive/50 data-invalid:ring-3 data-invalid:ring-destructive/20',
    className,
  );
