import { Menu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useDrawer } from '@/lib/useDrawer';
import { Navigation } from './Sidebar';

/** The navigation on a phone: the content of the sidebar, labels included, in a drawer opened from the status bar. */
export function NavDrawer() {
  return (
    <Sheet {...useDrawer()}>
      <SheetTrigger
        render={
          <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-full" aria-label="Open navigation" />
        }
      >
        <Menu />
      </SheetTrigger>
      <SheetContent side="left" className="gap-0 p-3 data-[side=left]:w-72">
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <Navigation collapsed={false} />
      </SheetContent>
    </Sheet>
  );
}
