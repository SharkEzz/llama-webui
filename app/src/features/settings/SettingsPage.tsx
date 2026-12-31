import {
  isLoopback,
  type Settings,
  type SystemInfo,
  type ThemeMode,
  DOWNLOADS_RANGE,
  HISTORY_RANGE,
  UPDATE_CHECK_HOURS,
} from '@llama-webui/shared';
import { ListChecks } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { GLASS } from '@/components/glass/glass';
import { GlassCard } from '@/components/glass/GlassCard';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Slider } from '@/components/ui/slider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { call } from '@/lib/api';
import { formatDuration, formatInt } from '@/lib/format';
import { useLlamaBuild } from '@/lib/llamaBuild';
import { type SettingsChange, type SettingsErrors, useSettingsEditor } from '@/lib/settings';
import { useTheme } from '@/lib/theme';
import { useDraft } from '@/lib/useDraft';
import { cn } from '@/lib/utils';
import { EnvField, GpuSwitches, SwitchRow, TextField } from './fields';

// Loaded when its tab is opened: its search and popover stay out of the page's chunk.
const LlamaCppTab = lazy(async () => ({ default: (await import('./LlamaCppTab')).LlamaCppTab }));

const INTERVALS = [250, 500, 1000, 2000].map((ms) => ({ value: String(ms), label: `${ms} ms` }));
const CONCURRENT_DOWNLOADS = Array.from({ length: DOWNLOADS_RANGE.max - DOWNLOADS_RANGE.min + 1 }, (_, i) => {
  const n = String(DOWNLOADS_RANGE.min + i);
  return { value: n, label: n };
});
const THEMES: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** Settings saved field by field (PATCH /api/settings); validation error shown under the field. */
export function SettingsPage() {
  const { settings, errors, save } = useSettingsEditor();
  const behind = useLlamaBuild((s) => s.status?.behind ?? 0);
  useEffect(() => {
    void useLlamaBuild.getState().open();
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/setup" />}>
          <ListChecks /> Run setup again
        </Button>
      </header>
      {!settings ? (
        <Skeleton className="h-72" />
      ) : (
        <Tabs defaultValue="general">
          <TabsList className={cn(GLASS, 'h-9 max-w-full scrollbar-none justify-start overflow-x-auto p-1 *:px-3')}>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="llama.cpp">
              llama.cpp
              {behind > 0 && (
                <Badge variant="secondary" className="num" title={`${formatInt(behind)} commits behind`}>
                  {formatInt(behind)}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="monitoring">Monitoring</TabsTrigger>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
          </TabsList>
          <TabsContent value="general">
            <General settings={settings} errors={errors} save={save} />
          </TabsContent>
          <TabsContent value="llama.cpp">
            <Suspense fallback={<Skeleton className="h-72" />}>
              <LlamaCppTab settings={settings} save={save} />
            </Suspense>
          </TabsContent>
          <TabsContent value="monitoring">
            <Monitoring settings={settings} save={save} />
          </TabsContent>
          <TabsContent value="appearance">
            <Appearance />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

interface SectionProps {
  settings: Settings;
  save: (change: SettingsChange) => Promise<boolean>;
}

function General({ settings, errors, save }: SectionProps & { errors: SettingsErrors }) {
  return (
    <div className="flex flex-col gap-4">
      <Server settings={settings} errors={errors} save={save} />
      <DownloadsCard settings={settings} errors={errors} save={save} />
      <GlassCard title="Environment variables">
        <EnvField
          id="env"
          hint="One variable per line, KEY=value. Applied to every profile started, and to benchmarks and Tuning sweeps; a profile variable with the same name wins. Takes effect at the next start."
          value={settings.env}
          error={errors.env}
          onCommit={(env) => void save({ env })}
        />
      </GlassCard>
    </div>
  );
}

function Server({ settings, errors, save }: SectionProps & { errors: SettingsErrors }) {
  return (
    <GlassCard title="llama-server">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <TextField
          id="binary"
          label="Binary"
          hint="Path, or name in the PATH."
          value={settings.binary}
          error={errors.binary}
          onCommit={(v) => void save({ binary: v })}
        />
        <TextField
          id="modelsDir"
          label="Models folder"
          hint="Default working directory of profiles."
          value={settings.modelsDir}
          error={errors.modelsDir}
          onCommit={(v) => void save({ modelsDir: v })}
        />
        <TextField
          id="host"
          label="Default host"
          hint={
            isLoopback(settings.host) ? (
              'llama-server only accepts connections from this machine. 0.0.0.0 opens it to your network.'
            ) : (
              <span className="text-warning">
                {settings.apiKey === ''
                  ? 'llama-server is reachable from your network, with no authentication: anyone on it can send prompts to the loaded model.'
                  : 'llama-server is reachable from your network: it asks for the API key.'}
              </span>
            )
          }
          value={settings.host}
          error={errors.host}
          onCommit={(v) => void save({ host: v })}
        />
        <TextField
          id="port"
          label="Default port"
          value={String(settings.port)}
          error={errors.port}
          inputMode="numeric"
          onCommit={(v) => void save({ port: Number(v) })}
        />
        <TextField
          id="apiKey"
          label="API key"
          hint="Given to the servers started here (a profile's own key wins, a running one keeps its key), and sent to one started elsewhere. It protects llama-server's port, not llama-webui: whoever opens this page can use the model and read the key."
          value={settings.apiKey}
          error={errors.apiKey}
          secret
          onCommit={(v) => void save({ apiKey: v })}
        />
      </div>
    </GlassCard>
  );
}

function DownloadsCard({ settings, errors, save }: SectionProps & { errors: SettingsErrors }) {
  return (
    <GlassCard title="Downloads">
      <div className="flex flex-col gap-1.5">
        <Label>Max concurrent downloads</Label>
        <Select
          items={CONCURRENT_DOWNLOADS}
          value={String(settings.maxConcurrentDownloads)}
          onValueChange={(v) => {
            if (v) void save({ maxConcurrentDownloads: Number(v) });
          }}
        >
          <SelectTrigger
            className="w-40"
            aria-label="Max concurrent downloads"
            aria-invalid={Boolean(errors.maxConcurrentDownloads)}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CONCURRENT_DOWNLOADS.map((n) => (
              <SelectItem key={n.value} value={n.value}>
                {n.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.maxConcurrentDownloads ? (
          <p className="text-xs text-destructive">{errors.maxConcurrentDownloads}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            How many models can download at the same time ({DOWNLOADS_RANGE.min}–{DOWNLOADS_RANGE.max}). Takes effect
            immediately; lowering the limit lets running downloads finish.
          </p>
        )}
      </div>
      <div className="mt-5">
        <SwitchRow
          id="checkModelUpdates"
          label="Check models for updates"
          hint={`Asks Hugging Face, when the Models page opens and at most every ${UPDATE_CHECK_HOURS} hours, whether the models downloaded from it have a new version. Off: only the Check for updates button does.`}
          checked={settings.checkModelUpdates}
          onChange={(checkModelUpdates) => void save({ checkModelUpdates })}
        />
      </div>
    </GlassCard>
  );
}

function Monitoring({ settings, save }: SectionProps) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [history, setHistory] = useDraft(settings.historySeconds);
  useEffect(() => {
    void call((api) => api.monitor.systemInfo()).then(setInfo, () => {});
  }, []);
  const c = settings.collectors;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <GlassCard title="Collection">
        <div className="flex flex-col gap-5">
          <SwitchRow
            id="nvml"
            label="NVML for NVIDIA GPUs"
            hint="Otherwise nvidia-smi (no PCIe bandwidth). Applied on the next llama-webui start."
            checked={c.nvml}
            onChange={(on) => void save({ collectors: { nvml: on } })}
          />
          <SwitchRow
            id="sys"
            label="CPU and memory"
            checked={c.system}
            onChange={(on) => void save({ collectors: { system: on } })}
          />
          <SwitchRow
            id="disk"
            label="Disks"
            checked={c.disk}
            onChange={(on) => void save({ collectors: { disk: on } })}
          />
          <div className="flex flex-col gap-1.5">
            <Label>Polling interval</Label>
            <Select
              items={INTERVALS}
              value={String(settings.pollIntervalMs)}
              onValueChange={(v) => {
                if (v) void save({ pollIntervalMs: Number(v) });
              }}
            >
              <SelectTrigger className="w-40" aria-label="Polling interval">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVALS.map((i) => (
                  <SelectItem key={i.value} value={i.value}>
                    {i.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between">
              <Label>History kept</Label>
              <span className="num text-sm text-muted-foreground">{formatDuration(history * 1000)}</span>
            </div>
            <Slider
              min={HISTORY_RANGE.min}
              max={HISTORY_RANGE.max}
              step={30}
              value={history}
              onValueChange={(v) => setHistory(typeof v === 'number' ? v : v[0]!)}
              onValueCommitted={(v) => void save({ historySeconds: typeof v === 'number' ? v : v[0]! })}
              aria-label="History kept, in seconds"
            />
          </div>
        </div>
      </GlassCard>
      <GlassCard title="Displayed GPUs">
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            A hidden GPU is no longer read (it is not woken up if asleep).
          </p>
          {!info ? (
            <Skeleton className="h-24" />
          ) : (
            <GpuSwitches gpus={info.gpus} hidden={settings.hiddenGpus} onChange={(change) => void save(change)} />
          )}
        </div>
      </GlassCard>
    </div>
  );
}

function Appearance() {
  const mode = useTheme((s) => s.mode);
  const setMode = useTheme((s) => s.setMode);
  return (
    <GlassCard title="Theme">
      <div className="flex flex-col gap-1.5">
        <Label>Interface theme</Label>
        <Select items={THEMES} value={mode} onValueChange={(v) => v && setMode(v)}>
          <SelectTrigger className="w-40" aria-label="Theme">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEMES.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">“System” follows the OS light or dark setting.</p>
      </div>
    </GlassCard>
  );
}
