import { useSearchParams } from 'react-router';
import type { ModelsTab } from '@/lib/models';

export const MODEL_TABS = [
  { value: 'model', label: 'Models' },
  { value: 'mmproj', label: 'Projectors' },
  { value: 'draft', label: 'Drafts' },
  { value: 'all', label: 'All' },
] as const satisfies readonly { value: ModelsTab; label: string }[];

export const SETTINGS_TABS = [
  { value: 'general', label: 'General' },
  { value: 'monitoring', label: 'Monitoring' },
  { value: 'appearance', label: 'Appearance' },
  { value: 'developer', label: 'Developer' },
] as const;

const TABS = { '/models': MODEL_TABS, '/settings': SETTINGS_TABS };
const ANCHORS = {
  '/bench': [
    ['new', 'New benchmark'],
    ['history', 'History'],
  ],
  '/quality': [
    ['new', 'New evaluation'],
    ['history', 'History'],
  ],
  '/tuning': [
    ['recommendations', 'Recommendations'],
    ['sweeps', 'Sweeps'],
    ['history', 'History'],
  ],
} as const;

type Tabs = (typeof TABS)[keyof typeof TABS];

function selectedTab<T extends Tabs>(tabs: T, params: URLSearchParams): T[number] {
  return tabs.find((tab) => tab.value === params.get('tab')) ?? tabs[0];
}

/** Keep existing links to the default tab and preserve other parameters such as a model detail dialog. */
function tabParams(tabs: Tabs, value: string, params: URLSearchParams) {
  const next = new URLSearchParams(params);
  if (value === tabs[0].value) next.delete('tab');
  else next.set('tab', value);
  return next;
}

export function usePageTab<T extends Tabs>(
  tabs: T,
): {
  value: T[number]['value'];
  onValueChange: (value: string) => void;
} {
  const [params, setParams] = useSearchParams();
  return {
    value: selectedTab(tabs, params).value,
    onValueChange: (value: string) => setParams(tabParams(tabs, value, params)),
  };
}

/** Only the page itself offers shortcuts. A comparison or a single run has its own controls. */
export function pageSections(path: string, search: string, hash: string) {
  if (path === '/models' || path === '/settings') {
    const tabs = TABS[path];
    const params = new URLSearchParams(search);
    const current = selectedTab(tabs, params);
    return tabs.map(({ value, label }) => ({
      label,
      to: { pathname: path, search: tabParams(tabs, value, params).toString() },
      active: value === current.value,
    }));
  }
  if (path === '/bench' || path === '/quality' || path === '/tuning') {
    return ANCHORS[path].map(([id, label]) => ({
      label,
      to: { pathname: path, search, hash: `#${id}` },
      active: hash === `#${id}`,
    }));
  }
  return [];
}
