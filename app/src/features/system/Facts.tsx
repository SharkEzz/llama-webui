import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Label / value fact list, values in mono on the right. */
export function Facts({ rows, className }: { rows: [string, ReactNode][]; className?: string }) {
  return (
    <dl className={cn('divide-y divide-border text-sm', className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 py-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right num">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
