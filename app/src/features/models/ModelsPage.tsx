import type { ModelEntry } from '@llama-webui/shared';
import { ArrowUp, Boxes, CloudDownload, Download, RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { GLASS } from '@/components/glass/glass';
import { GlassCard } from '@/components/glass/GlassCard';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { queueProgress, useDownloads } from '@/lib/downloads';
import { formatBytes, formatDuration, formatInt, formatParams, formatPct, plural } from '@/lib/format';
import { inTab, type ModelsTab, useModels } from '@/lib/models';
import { outdatedPaths, useModelUpdates } from '@/lib/modelUpdates';
import { useNow } from '@/lib/useNow';
import { cn } from '@/lib/utils';
import { DownloadSheet } from './hf/DownloadSheet';
import { ModelDetailDialog } from './ModelDetailDialog';

const matches = (m: ModelEntry, q: string) =>
  !q || [m.relPath, ...(m.ok ? [m.name, m.arch, m.quant] : [])].some((s) => s.toLowerCase().includes(q));

/** The GGUFs of the models folder, with their header metadata and whether Hugging Face has a newer version. */
export function ModelsPage() {
  const { list, error, loading, refresh } = useModels();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ModelsTab>('model');
  // Detail dialog in the URL (`?open=<path>`): the “Details” action of a finished download opens it.
  const [params, setParams] = useSearchParams();
  const open = params.get('open');
  const setOpen = (path: string | null) => setParams(path ? { open: path } : {}, { replace: true });
  const [sheet, setSheet] = useState(false);
  const progress = useDownloads((s) => queueProgress(s.items, s.live));
  const { updates, checking, load, check } = useModelUpdates();
  const [onlyUpdates, setOnlyUpdates] = useState(false);
  useEffect(() => {
    void refresh();
    void load();
  }, [refresh, load]);
  const outdated = useMemo(() => outdatedPaths(list?.models ?? [], updates), [list, updates]);
  // The last of them updated: the filter goes with its button.
  const filtered = onlyUpdates && outdated.size > 0;

  const q = query.trim().toLowerCase();
  const rows = useMemo(
    () => (list?.models ?? []).filter((m) => (filtered ? outdated.has(m.path) : inTab(m, kind)) && matches(m, q)),
    [list, kind, q, filtered, outdated],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Models</h1>
          {list && <p className="font-mono text-sm text-muted-foreground">{list.dir}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setSheet(true)}>
            <Download /> Download
            {progress !== null && <span className="num text-muted-foreground">· {formatPct(progress * 100)}</span>}
          </Button>
          <Button variant="secondary" onClick={() => void check()} disabled={checking}>
            <CloudDownload className={cn(checking && 'animate-pulse')} /> Check for updates
          </Button>
          <Button variant="secondary" onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={cn(loading && 'animate-spin')} /> Rescan
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" className={GLASS}>
          <AlertTitle>Scan failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!list ? (
        !error && <Skeleton className="h-64" />
      ) : list.models.length === 0 ? (
        <Alert className={GLASS}>
          <Boxes />
          <AlertTitle>No GGUF files in {list.setting}</AlertTitle>
          <AlertDescription>
            <p>
              <button type="button" className="underline underline-offset-4" onClick={() => setSheet(true)}>
                Download one from Hugging Face
              </button>
              , put models in this folder or change it in{' '}
              <Link to="/settings" className="underline underline-offset-4">
                Settings
              </Link>
              .
            </p>
          </AlertDescription>
        </Alert>
      ) : (
        <GlassCard>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <InputGroup className="max-w-sm">
                <InputGroupAddon>
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="File, name, architecture, quantization"
                />
              </InputGroup>
              {/* The updates are of every kind: their filter takes the place of the tabs' one. */}
              <Tabs
                value={filtered ? null : kind}
                onValueChange={(v: ModelsTab) => {
                  setOnlyUpdates(false);
                  setKind(v);
                }}
              >
                <TabsList className="h-9 p-1 *:px-3">
                  <TabsTrigger value="model">Models</TabsTrigger>
                  <TabsTrigger value="mmproj">Projectors</TabsTrigger>
                  <TabsTrigger value="draft">Drafts</TabsTrigger>
                  <TabsTrigger value="all">All</TabsTrigger>
                </TabsList>
              </Tabs>
              {outdated.size > 0 && (
                <Button
                  size="sm"
                  variant={filtered ? 'default' : 'outline'}
                  aria-pressed={filtered}
                  onClick={() => setOnlyUpdates(!filtered)}
                >
                  <ArrowUp /> {outdated.size} {plural(outdated.size, 'update')}
                </Button>
              )}
              {updates?.checkedAt != null && <LastCheck at={updates.checkedAt} />}
            </div>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No matching files.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead>
                    {/* On a phone: file, quantization and size; a tap on the row opens the rest. */}
                    <TableHead className="max-md:hidden">Arch</TableHead>
                    <TableHead>Quant</TableHead>
                    <TableHead className="text-right">Size</TableHead>
                    <TableHead className="text-right max-md:hidden">Parameters</TableHead>
                    <TableHead className="text-right max-md:hidden">Layers</TableHead>
                    <TableHead className="text-right max-md:hidden">Context</TableHead>
                    <TableHead className="text-right max-md:hidden">Experts</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((m) => (
                    <TableRow
                      key={m.path}
                      className={cn(m.ok && 'cursor-pointer')}
                      onClick={() => m.ok && setOpen(m.path)}
                    >
                      <TableCell className="max-w-md max-md:w-full max-md:max-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-mono text-xs">{m.relPath}</span>
                          {outdated.has(m.path) && (
                            <Badge>
                              <ArrowUp /> Update
                            </Badge>
                          )}
                          {m.ok && m.draftType !== null && <Badge variant="outline">{m.draftType}</Badge>}
                        </div>
                        {m.ok && m.name && (
                          <div className="truncate text-xs text-muted-foreground max-md:whitespace-normal">
                            {m.name}
                          </div>
                        )}
                      </TableCell>
                      {m.ok ? (
                        <>
                          <TableCell className="max-md:hidden">{m.arch}</TableCell>
                          <TableCell>
                            <Badge variant="secondary">{m.quant}</Badge>
                          </TableCell>
                          <TableCell className="text-right num">{formatBytes(m.fileBytes)}</TableCell>
                          <TableCell className="text-right num max-md:hidden">{formatParams(m.params)}</TableCell>
                          <TableCell className="text-right num max-md:hidden">{formatInt(m.blockCount)}</TableCell>
                          <TableCell className="text-right num max-md:hidden">
                            {m.contextLength > 0 ? formatInt(m.contextLength) : '—'}
                          </TableCell>
                          <TableCell className="text-right num max-md:hidden">
                            {m.expertCount > 0 ? `${m.expertCount} / ${m.expertUsedCount}` : '—'}
                          </TableCell>
                        </>
                      ) : (
                        <TableCell colSpan={7}>
                          <Badge variant="destructive">unreadable</Badge>
                          <span className="ml-2 text-xs text-muted-foreground">{m.error}</span>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </GlassCard>
      )}
      <ModelDetailDialog path={open} onClose={() => setOpen(null)} />
      <DownloadSheet
        open={sheet}
        onOpenChange={setSheet}
        onShow={(path) => {
          setSheet(false);
          setOpen(path);
        }}
      />
    </div>
  );
}

/** How long ago Hugging Face was last asked about the models. */
function LastCheck({ at }: { at: number }) {
  const ago = useNow(30_000) - at;
  return (
    <span className="ml-auto text-xs text-muted-foreground">
      {ago < 60_000
        ? 'Updates checked just now'
        : `Updates checked ${formatDuration(Math.floor(ago / 60_000) * 60_000)} ago`}
    </span>
  );
}
