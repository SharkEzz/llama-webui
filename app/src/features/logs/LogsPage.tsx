import { filterLogs, type LogLevel } from '@llama-webui/shared';
import { ArrowDownToLine, Copy, Eraser, ScrollText, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { GLASS } from '@/components/glass/glass';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { formatInt, plural } from '@/lib/format';
import { hideCurrentLogs, startLogsSync, useLogs } from '@/lib/logs';
import { cn } from '@/lib/utils';
import { LogList } from './LogList';
import { LogRow } from './LogRow';

const LEVELS: { value: LogLevel; label: string }[] = [
  { value: 'debug', label: 'Debug and above' },
  { value: 'info', label: 'Info and above' },
  { value: 'warn', label: 'Warnings and errors' },
  { value: 'error', label: 'Errors only' },
];

const EMPTY = {
  none: { title: 'No logs', description: 'Start llama-server from the Server page.' },
  cleared: { title: 'View cleared', description: 'New lines will appear here.' },
  filtered: { title: 'No lines match the filters', description: 'Lower the minimum level or change the search.' },
} as const;

export function LogsPage() {
  useEffect(() => {
    startLogsSync();
  }, []);
  const all = useLogs((s) => s.lines);
  const hiddenBefore = useLogs((s) => s.hiddenBefore);
  const [minLevel, setMinLevel] = useState<LogLevel>('debug');
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);

  const lines = useMemo(
    () =>
      filterLogs(hiddenBefore < 0 ? all : all.filter((l) => l.seq >= hiddenBefore), { minLevel, query: query.trim() }),
    [all, minLevel, query, hiddenBefore],
  );

  const visible = hiddenBefore < 0 ? all.length : all.filter((l) => l.seq >= hiddenBefore).length;
  const empty: keyof typeof EMPTY = all.length === 0 ? 'none' : visible === 0 ? 'cleared' : 'filtered';

  return (
    <div className="flex h-[calc(100dvh-5.5rem)] min-h-96 flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-3xl font-semibold tracking-tight">Logs</h1>
        <span className="text-sm text-muted-foreground">
          <span className="num text-foreground/80">{formatInt(lines.length)}</span> {plural(lines.length, 'line')}
          {lines.length !== all.length && (
            <>
              {' '}
              of <span className="num">{formatInt(all.length)}</span>
            </>
          )}
        </span>
      </header>

      <div className={cn(GLASS, 'flex flex-wrap items-center gap-3 p-3')}>
        <Select items={LEVELS} value={minLevel} onValueChange={(v) => v && setMinLevel(v)}>
          <SelectTrigger className="w-56" aria-label="Minimum level">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LEVELS.map((l) => (
              <SelectItem key={l.value} value={l.value}>
                {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-48 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="pl-8"
            aria-label="Search the logs"
          />
        </div>
        <div className="flex items-center gap-2">
          <Switch id="follow" checked={follow} onCheckedChange={setFollow} />
          <Label htmlFor="follow">Auto-follow</Label>
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={lines.length === 0}
          onClick={() =>
            void copyText(lines.map((l) => l.text).join('\n')).then(
              () => toast.success(`${lines.length} ${plural(lines.length, 'line')} copied`),
              (e: unknown) => toast.error(errorMessage(e)),
            )
          }
        >
          <Copy /> Copy
        </Button>
        <Button variant="ghost" size="sm" disabled={lines.length === 0} onClick={hideCurrentLogs}>
          <Eraser /> Clear view
        </Button>
      </div>

      <div className={cn(GLASS, 'relative min-h-0 flex-1 overflow-hidden')}>
        <LogList
          label="Logs"
          className="h-full overflow-auto bg-well p-3 inset-shadow-well"
          lines={lines}
          render={(line) => <LogRow line={line} query={query.trim()} />}
          follow={follow}
          onFollow={setFollow}
          empty={
            <Alert>
              <ScrollText />
              <AlertTitle>{EMPTY[empty].title}</AlertTitle>
              <AlertDescription>{EMPTY[empty].description}</AlertDescription>
            </Alert>
          }
        />
        {!follow && lines.length > 0 && (
          <Button size="sm" className="absolute right-4 bottom-4 shadow-lg" onClick={() => setFollow(true)}>
            <ArrowDownToLine /> Resume following
          </Button>
        )}
      </div>
    </div>
  );
}
