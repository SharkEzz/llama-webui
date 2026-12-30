import { ChevronDown, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { type ComponentProps, type ReactNode, type TransitionEvent, useLayoutEffect, useRef, useState } from 'react';
import { matchPath, NavLink, useLocation } from 'react-router';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useServer } from '@/lib/server';
import { cn } from '@/lib/utils';
import { type AppRoute, type FoldableGroup, GROUP_LABELS, isOff, navGroups, ROUTES } from './routes';
import { useSidebar } from './sidebarPrefs';

const overview = ROUTES.filter((r) => r.group === 'overview');
const main = navGroups(ROUTES.filter((r) => r.group !== 'settings' && r.group !== 'overview'));
const settings = ROUTES.find((r) => r.group === 'settings')!;

/**
 * One row. Collapsed, the sidebar is exactly as wide as a row's padding and icon (2.5rem inside its own padding):
 * the icons do not move between the two states, and a label, which starts right where the row ends, is clipped
 * rather than removed. It stays the row's accessible name and is revealed as the sidebar widens.
 */
const ROW =
  'group relative flex h-10 md:h-[clamp(2rem,4.15dvh,2.25rem)] w-full items-center gap-3 overflow-hidden rounded-lg px-3 text-sm transition-colors text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring';
const LABEL = 'overflow-hidden whitespace-nowrap';

/** Why a row is off, in its tooltip and its accessible name. */
const OFF_REASON = 'Not available with an external server: start one from a profile';

/** A tooltip beside the row: its name while its label is clipped, or why it is off. */
function RowTooltip({
  label,
  show,
  children,
}: {
  label: string;
  show: boolean;
  children: ComponentProps<typeof TooltipTrigger>['render'];
}) {
  return (
    <Tooltip disabled={!show}>
      <TooltipTrigger render={children} />
      <TooltipContent side="right" sideOffset={16}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function Item({ route, collapsed }: { route: AppRoute; collapsed: boolean }) {
  const Icon = route.icon;
  const { pathname } = useLocation();
  const row = useRef<HTMLDivElement>(null);
  const current = matchPath({ path: route.path, end: route.path === '/' }, pathname) !== null;
  useLayoutEffect(() => {
    if (current) row.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const off = useServer((s) => isOff(route.path, s.view?.state));
  // A button, not a link without an address: it keeps its place in the tab order, so its reason is read.
  if (off)
    return (
      <div ref={row}>
        <RowTooltip label={collapsed ? `${route.label}. ${OFF_REASON}` : OFF_REASON} show>
          <button
            type="button"
            aria-disabled="true"
            aria-current={current ? 'page' : undefined}
            className={cn(
              ROW,
              'cursor-not-allowed opacity-45 hover:bg-transparent hover:text-sidebar-foreground/70',
              current && 'bg-sidebar-primary/14',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className={LABEL}>{route.label}</span>
            <span className="sr-only">. {OFF_REASON}</span>
          </button>
        </RowTooltip>
      </div>
    );
  return (
    <div ref={row}>
      <RowTooltip label={route.label} show={collapsed}>
        <NavLink
          to={route.path}
          end={route.path === '/'}
          className={({ isActive }) =>
            cn(
              ROW,
              isActive &&
                'bg-sidebar-primary/14 text-sidebar-accent-foreground shadow-[0_0_20px_-8px] inset-shadow-highlight shadow-sidebar-primary/50 hover:bg-sidebar-primary/18',
            )
          }
        >
          {({ isActive }) => (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-y-2.5 left-1 w-0.5 rounded-full bg-sidebar-primary shadow-[0_0_8px] shadow-sidebar-primary/80 transition-opacity',
                  isActive ? 'opacity-100' : 'opacity-0',
                )}
              />
              <Icon className={cn('size-4 shrink-0', isActive && 'text-sidebar-primary')} aria-hidden="true" />
              <span className={LABEL}>{route.label}</span>
            </>
          )}
        </NavLink>
      </RowTooltip>
    </div>
  );
}

function Group({ id, routes, collapsed }: { id: FoldableGroup; routes: AppRoute[]; collapsed: boolean }) {
  const location = useLocation();
  const active = routes.some((route) => matchPath({ path: route.path, end: false }, location.pathname));
  const folded = useSidebar((s) => s.folded.includes(id));
  const setOpen = useSidebar((s) => s.setOpen);
  // Reveal a deep link without losing the saved preference. The user can still fold it on this page: a change of its
  // query or fragment (a tab, a dialog, a section) keeps it folded, going to another page forgets that.
  const [closedAt, setClosedAt] = useState<string | null>(null);
  if (closedAt !== null && closedAt !== location.pathname) setClosedAt(null);
  const open = !folded || (active && closedAt !== location.pathname);
  // A folded group that opens for its page does so at once: its current row scrolls into view as it mounts, which
  // takes a panel at its full height, not one that starts its transition at zero.
  const revealed = folded && open;
  // A group opened by its heading starts at zero height, so the scroll of its current row as it mounts falls short:
  // the row is scrolled into view again once the panel has its full height. With reduced motion the panel does not
  // start at zero, and that first scroll is enough.
  const showCurrentRow = (event: TransitionEvent<HTMLDivElement>) => {
    if (open && event.target === event.currentTarget && event.propertyName === 'height')
      event.currentTarget.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  };
  const items = routes.map((route) => <Item key={route.path} route={route} collapsed={collapsed} />);
  if (collapsed)
    return (
      <div className="flex flex-col gap-1">
        <div aria-hidden="true" className="mx-2 my-1 h-px bg-sidebar-border" />
        {items}
      </div>
    );

  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setClosedAt(next ? null : location.pathname);
        setOpen(id, next);
      }}
    >
      <CollapsibleTrigger
        className={cn(
          'flex h-7 w-full items-center justify-between gap-1 overflow-hidden rounded-md px-2.5 text-[0.6875rem] font-semibold tracking-wider whitespace-nowrap text-sidebar-foreground/60 uppercase hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset',
          active && !open && 'text-sidebar-primary',
        )}
      >
        {GROUP_LABELS[id]}
        <ChevronDown
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 motion-safe:transition-transform', !open && '-rotate-90')}
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        onTransitionEnd={showCurrentRow}
        className={cn(
          'flex h-(--collapsible-panel-height) flex-col gap-0.5 overflow-hidden',
          !revealed &&
            'transition-[height] duration-200 ease-out data-ending-style:h-0 motion-safe:data-starting-style:h-0 motion-reduce:transition-none',
        )}
      >
        {items}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What the sidebar and the phone's drawer (NavDrawer) share: the pages by group, `footer` above Settings. */
export function Navigation({ collapsed, footer }: { collapsed: boolean; footer?: ReactNode }) {
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2.5 overflow-hidden px-2.5">
        <LlamaMark />
        <span className={cn(LABEL, 'text-[0.9375rem] font-semibold tracking-tight')}>llama-webui</span>
      </div>
      <nav
        id="main-navigation"
        aria-label="Main navigation"
        className="mt-2 flex min-h-0 flex-1 flex-col gap-1.5 pb-1.5 [@media(max-height:30rem)]:overflow-y-auto"
      >
        <div className="flex shrink-0 flex-col gap-0.5">
          {overview.map((route) => (
            <Item key={route.path} route={route} collapsed={collapsed} />
          ))}
        </div>
        <div className="flex min-h-0 flex-1 scrollbar-thin flex-col gap-1.5 overflow-x-hidden overflow-y-auto *:shrink-0 [@media(max-height:30rem)]:flex-none">
          {main.map((group) => (
            <Group key={group[0]!.group} id={group[0]!.group} routes={group} collapsed={collapsed} />
          ))}
        </div>
      </nav>
      <div className="flex max-h-[40dvh] shrink-0 scrollbar-thin flex-col gap-0.5 overflow-x-hidden overflow-y-auto border-t border-sidebar-border pt-1.5 *:shrink-0">
        {footer}
        <Item route={settings} collapsed={collapsed} />
      </div>
    </>
  );
}

export function Sidebar() {
  const collapsed = useSidebar((s) => s.collapsed);
  const toggle = useSidebar((s) => s.toggle);
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';

  return (
    <aside className="sticky top-4 m-4 mr-0 flex h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border border-surface-border-bright/70 bg-sidebar p-3 text-sidebar-foreground shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur) backdrop-saturate-150">
      <Navigation
        collapsed={collapsed}
        footer={
          <RowTooltip label={toggleLabel} show={collapsed}>
            <button
              type="button"
              onClick={toggle}
              aria-label={toggleLabel}
              aria-expanded={!collapsed}
              aria-controls="main-navigation"
              className={ROW}
            >
              <ToggleIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className={LABEL}>Collapse</span>
            </button>
          </RowTooltip>
        }
      />
    </aside>
  );
}

/** Monogram: three bars of increasing height, like rising throughput. */
function LlamaMark() {
  return (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden="true">
      <rect x="2" y="11" width="4" height="7" rx="1.5" fill="var(--tone-blue)" />
      <rect x="8" y="7" width="4" height="11" rx="1.5" fill="var(--tone-teal)" />
      <rect x="14" y="2" width="4" height="16" rx="1.5" fill="var(--tone-amber)" />
    </svg>
  );
}
