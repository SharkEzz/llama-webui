import type { ComponentType } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import { AppLayout } from './AppLayout';
import { RouteError } from './RouteError';
import { MILESTONE_BY_PATH, ROUTES } from './routes';

/**
 * Each page is a chunk loaded on first visit (the initial bundle only holds the shell).
 * `load` must stay a literal import() so the bundler can split it.
 */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => ({
  lazy: { Component: async () => (await load())[name] },
});

const placeholder = (title: string) => ({
  lazy: {
    Component: async () => {
      const { PlaceholderPage } = await import('@/features/_placeholder/PlaceholderPage');
      return () => <PlaceholderPage title={title} />;
    },
  },
});

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    // First load of a deep URL (/bench reloaded): the shell right away, the page next.
    hydrateFallbackElement: <AppLayout loading />,
    // A page that fails to load (a chunk gone after a new build) or to render: the error and a reload.
    errorElement: <RouteError />,
    children: [
      { index: true, ...page(() => import('@/features/home/HomePage'), 'HomePage') },
      { path: 'setup', ...page(() => import('@/features/home/HomePage'), 'SetupPage') },
      { path: 'dashboard', element: <Navigate to="/" replace /> },
      { path: 'server', ...page(() => import('@/features/server/ServerPage'), 'ServerPage') },
      { path: 'profiles', ...page(() => import('@/features/profiles/ProfilesPage'), 'ProfilesPage') },
      { path: 'logs', ...page(() => import('@/features/logs/LogsPage'), 'LogsPage') },
      { path: 'system', ...page(() => import('@/features/system/SystemPage'), 'SystemPage') },
      { path: 'topology', ...page(() => import('@/features/topology/TopologyPage'), 'TopologyPage') },
      { path: 'memory', ...page(() => import('@/features/memory/MemoryPage'), 'MemoryPage') },
      { path: 'settings', ...page(() => import('@/features/settings/SettingsPage'), 'SettingsPage') },
      { path: 'models', ...page(() => import('@/features/models/ModelsPage'), 'ModelsPage') },
      { path: 'chat', ...page(() => import('@/features/chat/ChatPage'), 'ChatPage') },
      { path: 'chat/:id', ...page(() => import('@/features/chat/ChatPage'), 'ChatPage') },
      { path: 'bench', ...page(() => import('@/features/bench/BenchPage'), 'BenchPage') },
      { path: 'quality', ...page(() => import('@/features/quality/QualityPage'), 'QualityPage') },
      { path: 'quality/runs/:id', ...page(() => import('@/features/quality/RunPage'), 'RunPage') },
      { path: 'quality/compare', ...page(() => import('@/features/quality/ComparePage'), 'ComparePage') },
      { path: 'tuning', ...page(() => import('@/features/tuning/TuningPage'), 'TuningPage') },
      ...ROUTES.filter((r) => r.path in MILESTONE_BY_PATH).map((r) => ({
        path: r.path.slice(1),
        lazy: placeholder(r.label).lazy,
      })),
      { path: '*', ...placeholder('Page not found') },
    ],
  },
]);
