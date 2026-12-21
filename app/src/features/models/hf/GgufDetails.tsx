import type { HfGgufInfo } from '@llama-webui/shared';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { Facts } from '@/features/system/Facts';
import { errorMessage, errorTag } from '@/lib/api';
import { type GgufVariant, useDownloads } from '@/lib/downloads';
import { formatBytes, formatInt, formatParams, plural } from '@/lib/format';
import { memoryRows, offloadedWeightsBytes } from './details';
import { FitBadge } from './FitBadge';
import { useVramBytes } from './vram';

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/** A failed read of the header: its message, and the tag that tells a gated repository. */
interface HeaderError {
  readonly message: string;
  readonly tag: string | undefined;
}

/** A small heading of a section of a details panel. */
export function DetailsHeading({ children }: { children: string }) {
  return <h5 className="text-xs font-medium text-muted-foreground">{children}</h5>;
}

/**
 * The header of a variant, read when the panel opens (from disk, else from the Hub by range requests): the model's
 * facts and, for a regular model (`withMemory`), its weights and KV cache against the VRAM. Mount with
 * `key={repo + revision + key}`.
 */
export function GgufDetails({
  variant,
  withMemory,
  repoUrl,
}: {
  variant: GgufVariant;
  withMemory: boolean;
  repoUrl: string;
}) {
  const [info, setInfo] = useState<HfGgufInfo | null>(null);
  const [error, setError] = useState<HeaderError | null>(null);
  const { repo, revision, key } = variant;

  useEffect(() => {
    const ac = new AbortController();
    useDownloads
      .getState()
      .gguf({ repo, revision, key }, ac.signal)
      .then(
        (i) => !ac.signal.aborted && setInfo(i),
        (e: unknown) => !ac.signal.aborted && setError({ message: errorMessage(e), tag: errorTag(e) }),
      );
    return () => ac.abort();
  }, [repo, revision, key]);

  if (error)
    return (
      <div className="flex flex-col gap-0.5 text-xs">
        <p className="text-destructive">{error.message}</p>
        {error.tag === 'HfGated' && (
          <a
            className="inline-flex w-fit items-center gap-1 underline underline-offset-2"
            href={repoUrl}
            target="_blank"
            rel="noreferrer"
          >
            Accept the license on Hugging Face <ExternalLink className="size-3" />
          </a>
        )}
      </div>
    );
  if (!info) return <Skeleton className="h-40" aria-label="Reading the GGUF header" />;
  return (
    <>
      <div className="flex flex-col gap-1">
        <DetailsHeading>{info.source === 'disk' ? 'Model (from the file on disk)' : 'Model'}</DetailsHeading>
        <ModelFacts info={info} />
      </div>
      {withMemory && <MemoryFacts info={info} />}
    </>
  );
}

function ModelFacts({ info }: { info: HfGgufInfo }) {
  const rows: [string, ReactNode][] = [['Architecture', info.arch]];
  if (info.name) rows.push(['Name', info.name]);
  rows.push(
    ['Parameters', info.params > 0 ? formatParams(info.params) : '—'],
    ['Context', info.contextLength > 0 ? formatInt(info.contextLength) : '—'],
    ['Layers', formatInt(info.blockCount)],
    ['Heads / KV heads', `${formatInt(info.headCount)} / ${formatInt(info.headCountKv)}`],
    ['Experts (active)', info.expertCount > 0 ? `${info.expertCount} (${info.expertUsedCount})` : '—'],
    ['MTP layers', info.nextnLayers > 0 ? formatInt(info.nextnLayers) : '—'],
    ['Sliding window', info.slidingWindow ? formatInt(info.slidingWindow) : '—'],
    ['Recurrent', yesNo(info.recurrent)],
    ['Chat template', yesNo(info.hasChatTemplate)],
    ['Vocabulary', formatInt(info.vocabSize)],
    ['Tensors', formatInt(info.tensorCount)],
  );
  return <Facts rows={rows} className="text-xs [&>div]:py-1" />;
}

function MemoryFacts({ info }: { info: HfGgufInfo }) {
  const vram = useVramBytes();
  const rows: [string, ReactNode][] = [['Weights', formatBytes(offloadedWeightsBytes(info))]];
  if (info.hostBytes > 0) rows.push(['Kept in RAM', formatBytes(info.hostBytes)]);
  if (info.onDemandBytes > 0) rows.push(['Read on demand from disk', formatBytes(info.onDemandBytes)]);
  if (info.recurrentBytes > 0) rows.push(['Recurrent state', formatBytes(info.recurrentBytes)]);
  for (const r of memoryRows(info, vram))
    rows.push([
      `KV at ${formatInt(r.ctx)} tokens`,
      <span key={r.ctx} className="inline-flex items-center gap-2">
        {formatBytes(r.kvBytes)} · {formatBytes(r.totalBytes)} total
        {r.fit && <FitBadge fit={r.fit} />}
      </span>,
    ]);
  if (vram > 0) rows.push(['VRAM (visible GPUs)', formatBytes(vram)]);
  return (
    <div className="flex flex-col gap-1">
      <DetailsHeading>{`Memory (f16 KV cache, ${info.slots} ${plural(info.slots, 'slot')})`}</DetailsHeading>
      <Facts rows={rows} className="text-xs [&>div]:py-1" />
      <p className="text-xs text-muted-foreground">
        As llama-server sizes them by default. The totals are what a full offload puts in VRAM: the token embeddings
        stay in RAM
        {info.onDemandBytes > 0 &&
          ', and the per-layer embedding table is read from the file as it is needed (--lazy-mode auto)'}
        . Compute buffers come on top; a quantized KV cache, a smaller context or fewer slots (-np) take less.
      </p>
    </div>
  );
}
