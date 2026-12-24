import { useState } from 'react';
import { useLocation } from 'react-router';

/** Open state of a drawer that leads to other pages: any navigation closes it, even to the page already shown. */
export function useDrawer(): { open: boolean; onOpenChange: (open: boolean) => void } {
  const { key } = useLocation();
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  if (openedAt !== null && openedAt !== key) setOpenedAt(null);
  return { open: openedAt === key, onOpenChange: (open) => setOpenedAt(open ? key : null) };
}
