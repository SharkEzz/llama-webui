import { create } from 'zustand';
import { debugStore } from '@/lib/debug/stores';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { type FoldableGroup, GROUP_LABELS } from './routes';

const KEY = 'llama-webui:sidebar';
const FOLDED_KEY = 'llama-webui:sidebar:folded';

/** Sidebar state as stored by the browser; anything else than "collapsed" means expanded. */
export function parseCollapsed(raw: string | null): boolean {
  return raw === 'collapsed';
}

export function parseFolded(raw: string | null): FoldableGroup[] {
  return raw?.split(',').filter((id): id is FoldableGroup => Object.hasOwn(GROUP_LABELS, id)) ?? [];
}

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

interface SidebarState {
  /** The user's choice, kept by the browser from one visit to the next. */
  collapsed: boolean;
  toggle: () => void;
  folded: FoldableGroup[];
  setOpen: (group: FoldableGroup, open: boolean) => void;
}

export const useSidebar = create<SidebarState>((set, get) => ({
  collapsed: parseCollapsed(stored(KEY)),
  folded: parseFolded(stored(FOLDED_KEY)),
  setOpen(group, open) {
    const folded = get().folded.filter((id) => id !== group);
    if (!open) folded.push(group);
    try {
      localStorage.setItem(FOLDED_KEY, folded.join(','));
    } catch {}
    set({ folded });
  },
  toggle() {
    const collapsed = !get().collapsed;
    try {
      localStorage.setItem(KEY, collapsed ? 'collapsed' : 'expanded');
    } catch {}
    set({ collapsed });
  },
}));

/**
 * `narrow`: below Tailwind's md, where the labels do not fit and the sidebar is icons only whatever the choice.
 * `collapsed`: what the layout shows.
 */
export function useSidebarLayout(): { collapsed: boolean; narrow: boolean } {
  const chosen = useSidebar((s) => s.collapsed);
  const narrow = !useMediaQuery('(min-width: 48rem)');
  return { collapsed: chosen || narrow, narrow };
}

debugStore('sidebar', useSidebar);
