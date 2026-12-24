import { Link } from 'react-router';
import { ServerStateBadge } from '@/features/server/ServerStateBadge';
import { useHealth } from '@/lib/health';
import { useServer } from '@/lib/server';
import { cn } from '@/lib/utils';
import { useWs, WS_STATUS_UI } from '@/lib/ws';
import { NavDrawer } from './NavDrawer';
import { useNarrow } from './sidebarPrefs';
import { ThemeToggle } from './ThemeToggle';

const DOT: Record<'ok' | 'wait' | 'down', string> = {
  ok: 'bg-success shadow-[0_0_10px] shadow-success/60',
  wait: 'bg-tone-amber animate-pulse',
  down: 'bg-destructive',
};

export function StatusBar() {
  const status = useWs((s) => s.status);
  const version = useHealth((s) => s.health?.version);
  const ui = WS_STATUS_UI[status];
  const server = useServer((s) => s.view?.state);
  const narrow = useNarrow();

  return (
    <div className="flex h-10 items-center justify-end gap-3 rounded-full border border-surface-border-bright/80 bg-surface-strong px-3.5 text-sm shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur) backdrop-saturate-150">
      <div className="mr-auto flex min-w-0 items-center gap-1 max-md:-ml-1.5">
        {narrow && <NavDrawer />}
        {server && status === 'open' && (
          <Link
            to="/server"
            className="flex min-w-0 items-center gap-2 overflow-hidden rounded-full px-2.5 py-1 transition-colors hover:bg-accent"
            title="View server"
          >
            <span className="whitespace-nowrap text-muted-foreground max-sm:sr-only">llama-server</span>
            <ServerStateBadge state={server} />
            {'profile' in server && <span className="truncate text-muted-foreground">{server.profile}</span>}
          </Link>
        )}
      </div>
      <output className="flex items-center gap-2" aria-live="polite">
        <span className={cn('size-2 rounded-full', DOT[ui.tone])} aria-hidden="true" />
        <span className={cn('max-[25rem]:sr-only', ui.tone === 'down' ? 'text-destructive' : 'text-muted-foreground')}>
          {ui.label}
        </span>
      </output>
      {version && (
        <span className="whitespace-nowrap text-muted-foreground max-sm:sr-only">
          API <span className="num text-foreground/80">{version}</span>
        </span>
      )}
      <ThemeToggle />
    </div>
  );
}
