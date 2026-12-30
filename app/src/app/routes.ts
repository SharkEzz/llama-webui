import type { ServerState } from '@llama-webui/shared';
import {
  Activity,
  Boxes,
  ClipboardCheck,
  Cpu,
  Gauge,
  MemoryStick,
  MessageSquare,
  Network,
  ScrollText,
  Server,
  Settings,
  SlidersHorizontal,
  Wand2,
} from 'lucide-react';
import { matchPath } from 'react-router';

/** The first three links stay visible. The remaining groups can be folded independently. */
export const GROUP_LABELS = {
  library: 'Library',
  monitor: 'Monitoring',
  tune: 'Evaluation & Tuning',
} as const;
export type FoldableGroup = keyof typeof GROUP_LABELS;

export const ROUTES = [
  { path: '/', label: 'Dashboard', icon: Activity, group: 'overview' },
  { path: '/chat', label: 'Chat', icon: MessageSquare, group: 'overview' },
  { path: '/server', label: 'Server', icon: Server, group: 'overview' },
  { path: '/models', label: 'Models', icon: Boxes, group: 'library' },
  { path: '/profiles', label: 'Profiles', icon: SlidersHorizontal, group: 'library' },
  { path: '/system', label: 'System', icon: Cpu, group: 'monitor' },
  { path: '/topology', label: 'Topology', icon: Network, group: 'monitor' },
  { path: '/memory', label: 'Memory map', icon: MemoryStick, group: 'monitor' },
  { path: '/logs', label: 'Logs', icon: ScrollText, group: 'monitor' },
  { path: '/bench', label: 'Benchmark', icon: Gauge, group: 'tune' },
  { path: '/quality', label: 'Quality', icon: ClipboardCheck, group: 'tune' },
  { path: '/tuning', label: 'Tuning', icon: Wand2, group: 'tune' },
  { path: '/settings', label: 'Settings', icon: Settings, group: 'settings' },
] as const;

export type AppRoute = (typeof ROUTES)[number];
export type NavGroup = AppRoute['group'];

/** Pages that use every pixel of a very wide window; the content of the others stops growing (see AppLayout). */
const FULL_WIDTH = ['/chat', '/topology', '/memory', '/logs'] satisfies AppRoute['path'][];

export function isFullWidth(pathname: string): boolean {
  return FULL_WIDTH.some((path) => matchPath({ path, end: false }, pathname) !== null);
}

/** Pages that need a server llama-webui started: an external one has no known command, and is never stopped. */
const NEEDS_OWN_SERVER = ['/memory', '/bench', '/quality', '/tuning'] satisfies AppRoute['path'][];

/** Whether the entry of `path` is off in the navigation: its page has nothing to do with an external server. */
export function isOff(path: AppRoute['path'], state: ServerState | undefined): boolean {
  return state?.kind === 'external' && NEEDS_OWN_SERVER.some((p) => p === path);
}

/** Consecutive entries of the same group, in order. */
export function navGroups<R extends { group: string }>(routes: readonly R[]): R[][] {
  const groups: R[][] = [];
  for (const route of routes) {
    const last = groups.at(-1);
    if (last?.[0]?.group === route.group) last.push(route);
    else groups.push([route]);
  }
  return groups;
}

/** Milestone that will deliver each still-empty page. */
export const MILESTONE_BY_PATH: Record<string, string> = {};
