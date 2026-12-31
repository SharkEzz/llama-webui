import {
  fileName,
  type DownloadItem,
  type HfRepo,
  type HfVariant,
  isDownloadActive,
  type VramFit,
  vramFit,
} from '@llama-webui/shared';
import { ArrowLeft, Check, ChevronRight, Copy, Download, ExternalLink, Lock } from 'lucide-react';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, errorTag } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { useDownloads } from '@/lib/downloads';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { hfReference, hubFileUrl, isRegular } from './details';
import { FitBadge } from './FitBadge';
import { DetailsHeading, GgufDetails } from './GgufDetails';
import { useVramBytes } from './vram';

/** Projector suggested with a model: F16, else BF16, else the smallest. */
const preferredProjector = (ps: ReadonlyArray<HfVariant>) =>
  ps.find((p) => p.quant === 'F16') ?? ps.find((p) => p.quant === 'BF16') ?? ps[0] ?? null;

/** A failed read of the repository: its message, and the tag that tells a gated or an unknown repository. */
interface RepoError {
  readonly message: string;
  readonly tag: string | undefined;
}

export interface RepoHint {
  file: string | null;
  quant: string | null;
}

/**
 * A repository's GGUF variants, with what is on disk or queued; mount with `key={id}`. `delayMs`: wait before asking
 * the Hub (an id being typed remounts it on every keystroke); `notFound`: shown under a “not found” error.
 */
/** A model that is neither a projector nor a draft model: the one the VRAM fit and the projector add-on are for. */
const regular = (v: HfVariant) => isRegular(v.kind, v.draftType);

export function RepoView({
  id,
  hint,
  endpoint,
  onBack,
  delayMs = 0,
  notFound,
}: {
  id: string;
  hint: RepoHint;
  endpoint: string;
  onBack?: () => void;
  delayMs?: number;
  notFound?: ReactNode;
}) {
  const [repo, setRepo] = useState<HfRepo | null>(null);
  const [error, setError] = useState<RepoError | null>(null);
  const [withProjector, setWithProjector] = useState(true);
  const [busy, setBusy] = useState(false);
  const items = useDownloads((s) => s.items);
  const enqueue = useDownloads((s) => s.enqueue);
  const vram = useVramBytes();
  // Hub ids are case-insensitive: the items hold the canonical one, `id` is what was typed.
  const lid = id.toLowerCase();
  const ofRepo = (i: DownloadItem) => i.repo.toLowerCase() === lid;
  // A download of this repo that finishes changes what is on disk: list again.
  const doneHere = items.filter((i) => ofRepo(i) && i.status === 'done').length;

  /** Only the first load waits for `delayMs`: a reload after a download is not typing. */
  const firstLoad = useRef(true);
  // Read when the load is planned, without planning another when it changes.
  const delay = useEffectEvent(() => (firstLoad.current ? delayMs : 0));

  useEffect(() => {
    const ac = new AbortController();
    const t = setTimeout(() => {
      firstLoad.current = false;
      useDownloads
        .getState()
        .repo(id, ac.signal)
        .then(
          (r) => {
            setRepo(r);
            setError(null);
          },
          (e: unknown) => {
            if (ac.signal.aborted) return;
            setError({ message: errorMessage(e), tag: errorTag(e) });
          },
        );
    }, delay());
    return () => {
      clearTimeout(t);
      ac.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- doneHere is a trigger: reload when a download of this repo finishes
  }, [id, doneHere]);

  const queued = new Set(items.filter((i) => ofRepo(i) && isDownloadActive(i.status)).map((i) => i.key));
  const back = onBack && (
    <Button size="xs" variant="ghost" className="w-fit" onClick={onBack}>
      <ArrowLeft /> Results
    </Button>
  );

  if (error)
    return (
      <div className="flex flex-col gap-2">
        {back}
        <Alert variant="destructive">
          <AlertTitle>{id}</AlertTitle>
          <AlertDescription>
            <p>{error.message}</p>
            {error.tag === 'HfGated' && (
              <a
                className="inline-flex items-center gap-1 underline underline-offset-2"
                href={`${endpoint}/${id}`}
                target="_blank"
                rel="noreferrer"
              >
                Open the repository <ExternalLink className="size-3" />
              </a>
            )}
          </AlertDescription>
        </Alert>
        {error.tag === 'HfNotFound' && notFound}
      </div>
    );
  if (!repo)
    return (
      <div className="flex flex-col gap-2">
        {back}
        <Skeleton className="h-48" />
      </div>
    );

  const projector = preferredProjector(repo.projectors);
  const offerProjector =
    projector !== null && !repo.projectors.some((p) => p.present === 'complete' || queued.has(p.key));
  const download = async (v: HfVariant) => {
    const keys = [v.key];
    // The projector goes with a regular model, not with a draft model.
    if (regular(v) && offerProjector && withProjector) keys.push(projector.key);
    setBusy(true);
    try {
      await enqueue(repo.id, repo.sha, keys);
    } finally {
      setBusy(false);
    }
  };
  const highlighted = (v: HfVariant) =>
    (hint.file !== null && v.files.some((f) => f.path === hint.file)) ||
    (hint.quant !== null && v.quant?.toLowerCase() === hint.quant.toLowerCase());

  const row = (v: HfVariant) => (
    <VariantRow
      key={v.key}
      v={v}
      repo={repo}
      queued={queued.has(v.key)}
      fit={regular(v) ? vramFit(v.totalBytes, vram) : null}
      highlight={highlighted(v)}
      busy={busy}
      onDownload={() => void download(v)}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      {back}
      <div className="flex flex-col gap-0.5">
        <a
          className="inline-flex w-fit items-center gap-1 font-medium underline-offset-2 hover:underline"
          href={repo.url}
          target="_blank"
          rel="noreferrer"
        >
          {repo.id} <ExternalLink className="size-3" />
        </a>
        <p className="truncate font-mono text-xs text-muted-foreground" title={repo.dir}>
          → {repo.dir}
        </p>
      </div>
      {repo.gated && (
        <Alert>
          <Lock />
          <AlertDescription>
            Gated repository: accept its license on{' '}
            <a className="underline underline-offset-2" href={repo.url} target="_blank" rel="noreferrer">
              Hugging Face
            </a>{' '}
            with the account of your token first.
          </AlertDescription>
        </Alert>
      )}
      {repo.variants.length === 0 && repo.projectors.length === 0 && repo.drafts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No GGUF file in this repository.</p>
      ) : (
        <>
          {offerProjector && repo.variants.length > 0 && (
            <div className="flex items-center gap-2">
              <Checkbox id="hf-with-projector" checked={withProjector} onCheckedChange={(v) => setWithProjector(v)} />
              <Label htmlFor="hf-with-projector" className="font-normal">
                Also download the projector ({projector.quant ?? projector.name}, {formatBytes(projector.totalBytes)})
                for image input
              </Label>
            </div>
          )}
          <div className="flex flex-col gap-1">{repo.variants.map(row)}</div>
          {repo.projectors.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-xs font-medium text-muted-foreground">Projectors (mmproj)</h4>
              {repo.projectors.map(row)}
            </div>
          )}
          {repo.drafts.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-xs font-medium text-muted-foreground">Draft models</h4>
              {repo.drafts.map(row)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function VariantRow({
  v,
  repo,
  queued,
  fit,
  highlight,
  busy,
  onDownload,
}: {
  v: HfVariant;
  repo: HfRepo;
  queued: boolean;
  fit: VramFit | null;
  highlight: boolean;
  busy: boolean;
  onDownload: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn('rounded-md', highlight ? 'bg-accent' : open ? 'bg-muted/30' : 'hover:bg-muted/50')}
    >
      <div className="flex items-center gap-2 py-1.5 pr-2 pl-1">
        <CollapsibleTrigger
          render={<Button size="icon-xs" variant="ghost" aria-label={open ? 'Hide the details' : 'Show the details'} />}
        >
          <ChevronRight className={cn('transition-transform', open && 'rotate-90')} />
        </CollapsibleTrigger>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{v.quant ?? '—'}</Badge>
            <span className="truncate font-mono text-xs" title={v.key}>
              {v.name}
            </span>
          </div>
          <div className="num text-xs text-muted-foreground">
            {formatBytes(v.totalBytes)}
            {v.files.length > 1 && ` · ${v.files.length} parts`}
          </div>
        </div>
        {fit && <FitBadge fit={fit} />}
        {v.present === 'complete' ? (
          <Badge variant="outline">
            <Check /> Downloaded
          </Badge>
        ) : queued ? (
          <Badge variant="outline">Queued</Badge>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy} onClick={onDownload}>
            <Download /> {v.present === 'partial' ? 'Resume' : 'Download'}
          </Button>
        )}
      </div>
      <CollapsibleContent>
        <VariantDetails v={v} repo={repo} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What a file of a variant has on disk. */
function fileState(f: HfVariant['files'][number]): string {
  switch (f.state) {
    case 'complete':
      return 'On disk';
    case 'begun':
      return `Begun · ${formatBytes(f.localBytes)}`;
    case 'absent':
      return 'Not on disk';
  }
}

/** The panel of a variant: its parts, links, and the header read when it opens. */
function VariantDetails({ v, repo }: { v: HfVariant; repo: HfRepo }) {
  const reference = hfReference(repo.id, v);
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-3">
      <div className="flex flex-col gap-1">
        <DetailsHeading>{v.files.length > 1 ? `${v.files.length} parts` : 'File'}</DetailsHeading>
        <ul className="flex flex-col gap-1">
          {v.files.map((f) => (
            <li key={f.path} className="flex items-baseline gap-2 text-xs">
              <a
                className="min-w-0 flex-1 truncate font-mono underline-offset-2 hover:underline"
                href={hubFileUrl(repo.url, repo.sha, f.path)}
                target="_blank"
                rel="noreferrer"
                title={f.path}
              >
                {fileName(f.path)}
              </a>
              {f.sha256 && (
                <button
                  type="button"
                  className="font-mono text-muted-foreground hover:text-foreground"
                  title={`SHA-256 ${f.sha256} (copy)`}
                  onClick={() => void copyText(f.sha256 ?? '').then(() => toast.success('SHA-256 copied'))}
                >
                  {f.sha256.slice(0, 8)}
                </button>
              )}
              <span className="num text-muted-foreground">{formatBytes(f.size)}</span>
              <span
                className={cn('w-28 text-right', f.state === 'complete' ? 'text-foreground' : 'text-muted-foreground')}
              >
                {fileState(f)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button
          size="xs"
          variant="outline"
          render={<a href={hubFileUrl(repo.url, repo.sha, v.key)} target="_blank" rel="noreferrer" />}
          nativeButton={false}
        >
          <ExternalLink /> Open on Hugging Face
        </Button>
        {reference !== null && (
          <Button
            size="xs"
            variant="outline"
            title="The reference llama-server's -hf option takes"
            onClick={() => void copyText(reference).then(() => toast.success(`${reference} copied`))}
          >
            <Copy /> Copy {reference}
          </Button>
        )}
      </div>
      <GgufDetails
        key={`${repo.id}@${repo.sha}:${v.key}`}
        variant={{ repo: repo.id, revision: repo.sha, key: v.key }}
        withMemory={regular(v)}
        repoUrl={repo.url}
      />
    </div>
  );
}
