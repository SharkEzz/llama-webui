import { type DownloadItem, draftTypeOf, isDownloadActive } from '@llama-webui/shared';
import { Check, ChevronRight, ExternalLink, RotateCcw, Trash2, X } from 'lucide-react';
import React, { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Progress } from '@/components/ui/progress';
import { Facts } from '@/features/system/Facts';
import { downloadPath, useDownloads } from '@/lib/downloads';
import { formatBps, formatBytes, formatDuration, formatPct } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import { cn } from '@/lib/utils';
import { baseName, isRegular, queueParts, shortSha, type QueuePart } from './details';
import { DetailsHeading, GgufDetails } from './GgufDetails';

const MAX_FINISHED = 20;

/** The download queue: running and queued items first, then the last finished ones. */
export function QueueList({ endpoint, onShow }: { endpoint: string; onShow: (path: string) => void }) {
  // No `live` here: only the running rows follow the progress messages.
  const items = useDownloads((s) => s.items);
  const clearFinished = useDownloads((s) => s.clearFinished);
  const active = items
    .filter((i) => isDownloadActive(i.status))
    .toSorted((a, b) => Number(b.status === 'downloading') - Number(a.status === 'downloading') || a.id - b.id);
  const finished = items
    .filter((i) => !isDownloadActive(i.status))
    .toSorted((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .slice(0, MAX_FINISHED);
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Downloads</h3>
        {finished.length > 0 && (
          <Button size="xs" variant="ghost" onClick={() => void clearFinished()}>
            Clear finished
          </Button>
        )}
      </div>
      <ul className="flex flex-col gap-2">
        {[...active, ...finished].map((i) => (
          <QueueRow key={i.id} item={i} endpoint={endpoint} onShow={onShow} />
        ))}
      </ul>
    </section>
  );
}

function QueueRow({
  item,
  endpoint,
  onShow,
}: {
  item: DownloadItem;
  endpoint: string;
  onShow: (path: string) => void;
}) {
  const cancel = useDownloads((s) => s.cancel);
  const retry = useDownloads((s) => s.retry);
  const remove = useDownloads((s) => s.remove);
  const active = isDownloadActive(item.status);
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-lg border border-border/60 bg-background/40">
      <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-1.5 p-2.5 pl-1.5">
        <div className="flex items-start gap-1.5">
          <CollapsibleTrigger
            render={
              <Button size="icon-xs" variant="ghost" aria-label={open ? 'Hide the details' : 'Show the details'} />
            }
          >
            <ChevronRight className={cn('transition-transform', open && 'rotate-90')} />
          </CollapsibleTrigger>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              {item.quant && <Badge variant="secondary">{item.quant}</Badge>}
              {item.kind === 'mmproj' && <Badge variant="outline">mmproj</Badge>}
              {draftTypeOf(item.name) !== null && <Badge variant="outline">draft</Badge>}
              {item.replaces && <Badge variant="outline">update</Badge>}
              <span className="truncate font-mono text-xs" title={item.name}>
                {item.name}
              </span>
            </div>
            <div className="truncate text-xs text-muted-foreground">{item.repo}</div>
          </div>
          {active ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Cancel the download"
              onClick={() => void cancel(item.id)}
            >
              <X />
            </Button>
          ) : (
            <div className="flex gap-1">
              {item.status === 'done' && (
                <Button size="xs" variant="ghost" onClick={() => onShow(downloadPath(item))}>
                  Details
                </Button>
              )}
              {(item.status === 'error' || item.status === 'canceled') && (
                <Button size="icon-xs" variant="ghost" aria-label="Retry" onClick={() => void retry(item.id)}>
                  <RotateCcw />
                </Button>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Remove from the list"
                onClick={() => void remove(item.id)}
              >
                <Trash2 />
              </Button>
            </div>
          )}
        </div>
        <div className="pl-7">
          <RowStatus item={item} endpoint={endpoint} />
        </div>
        <CollapsibleContent>
          <QueueDetails item={item} endpoint={endpoint} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function getComponentByPart(p: QueuePart): React.ReactNode {
  const { state } = p;
  switch (state) {
    case 'current':
      return formatPct(p.size > 0 ? (p.bytes / p.size) * 100 : 0);
    case 'done':
      return (
        <>
          <Check className="size-3" /> Written
        </>
      );
    case 'staged':
      return (
        <>
          <Check className="size-3" /> Ready
        </>
      );
    case 'missing':
      return 'Not written';
    default:
      return 'Waiting';
  }
}

/** The panel of a queue item: its parts and where each stands, its commit and folder, then the variant's header. */
function QueueDetails({ item, endpoint }: { item: DownloadItem; endpoint: string }) {
  const live = useDownloads((s) => s.live.find((l) => l.id === item.id) ?? null);
  const parts = queueParts(item, item.status === 'downloading' ? live : null);
  const repoUrl = `${endpoint}/${item.repo}`;
  return (
    <div className="flex flex-col gap-3 pt-1 pl-7">
      <div className="flex flex-col gap-1">
        <DetailsHeading>{parts.length > 1 ? `${parts.length} parts` : 'File'}</DetailsHeading>
        <ul className="flex flex-col gap-1">
          {parts.map((p) => (
            <li key={p.path} className="flex items-baseline gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono" title={p.path}>
                {baseName(p.path)}
              </span>
              <span className="num text-muted-foreground">
                {p.state === 'current' ? `${formatBytes(p.bytes)} of ${formatBytes(p.size)}` : formatBytes(p.size)}
              </span>
              <span
                className={cn(
                  'inline-flex w-20 items-center justify-end gap-1',
                  (p.state === 'waiting' || p.state === 'missing') && 'text-muted-foreground',
                )}
              >
                {getComponentByPart(p)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <Facts
        className="text-xs [&>div]:py-1"
        rows={[
          [
            'Commit',
            <a
              key="commit"
              className="font-mono underline-offset-2 hover:underline"
              href={`${repoUrl}/tree/${item.revision}`}
              target="_blank"
              rel="noreferrer"
              title={item.revision}
            >
              {shortSha(item.revision)}
            </a>,
          ],
          [
            'Folder',
            <span key="folder" className="block max-w-72 truncate font-mono" title={item.dir}>
              {item.dir}
            </span>,
          ],
        ]}
      />
      <GgufDetails
        key={`${item.repo}@${item.revision}:${item.key}`}
        variant={{ repo: item.repo, revision: item.revision, key: item.key }}
        withMemory={isRegular(item.kind, draftTypeOf(item.name))}
        repoUrl={repoUrl}
      />
    </div>
  );
}

function RowStatus({ item, endpoint }: { item: DownloadItem; endpoint: string }) {
  const total = formatBytes(item.totalBytes);
  switch (item.status) {
    case 'queued':
      return <p className="text-xs text-muted-foreground">Queued · {total}</p>;
    case 'downloading':
      return <Running item={item} />;
    case 'done':
      return (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Check className="size-3" /> {item.replaces ? 'Updated' : 'Downloaded'} · {total}
        </p>
      );
    case 'canceled':
      return <p className="text-xs text-muted-foreground">Canceled</p>;
    case 'error':
      return (
        <div className="flex flex-col gap-0.5 text-xs">
          <p className="text-destructive">{item.error ?? 'Failed'}</p>
          {item.code === 'hf-gated' && (
            <a
              className="inline-flex w-fit items-center gap-1 underline underline-offset-2"
              href={`${endpoint}/${item.repo}`}
              target="_blank"
              rel="noreferrer"
            >
              Accept the license on Hugging Face <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      );
  }
}

/** The progress of a running download: its bar, its phase or its rate, its part. */
export function Running({ item }: { item: DownloadItem }) {
  const live = useDownloads((s) => s.live.find((l) => l.id === item.id) ?? null);
  const now = useNow(1000);
  const done = live?.bytesDone ?? item.bytesDone;
  const pct = item.totalBytes > 0 ? (done / item.totalBytes) * 100 : 0;
  const parts = item.files.length > 1 && live ? item.files.findIndex((f) => f.path === live.file) + 1 : 0;
  let detail: string;
  if (live?.phase === 'verifying') detail = 'Checking the partial file…';
  else if (live?.phase === 'waiting') detail = 'Downloaded, waiting for the benchmark to end…';
  else if (live?.phase === 'retrying')
    detail = `Connection lost, retrying in ${formatDuration(Math.max(0, (live.retryAt ?? now) - now))}`;
  else {
    const bps = live?.bps ?? 0;
    const eta = bps > 0 ? ` · ${formatDuration(((item.totalBytes - done) / bps) * 1000)} left` : '';
    detail = `${formatBytes(done)} of ${formatBytes(item.totalBytes)} · ${formatBps(bps)}${eta}`;
  }
  return (
    <div className="flex flex-col gap-1">
      <Progress value={pct} />
      <p className="flex justify-between gap-2 num text-xs text-muted-foreground">
        <span className="truncate">{detail}</span>
        <span>
          {parts > 0 && `part ${parts}/${item.files.length} · `}
          {formatPct(pct)}
        </span>
      </p>
    </div>
  );
}
