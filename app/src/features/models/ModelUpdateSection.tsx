import { isDownloadActive, type ModelCommit, type ModelCommits, type ModelUpdate } from '@llama-webui/shared';
import { ArrowUp, Check, ExternalLink, ShieldCheck } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { downloadPath, useDownloads } from '@/lib/downloads';
import { formatBytes, formatDate, plural } from '@/lib/format';
import { useModelUpdates } from '@/lib/modelUpdates';
import { shortSha } from './hf/details';
import { Running } from './hf/QueueList';

const LINK = 'inline-flex items-center gap-1 underline underline-offset-2';

function HubLink({ href, title, children }: { href: string; title?: string; children: ReactNode }) {
  return (
    <a className={LINK} href={href} title={title} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Where the model stands against its Hugging Face repository, the update, and the commits since it was downloaded. */
export function ModelUpdateSection({ update, fileBytes }: { update: ModelUpdate; fileBytes: number }) {
  const { status, repo, url, revision, latest, since } = update;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border/60 bg-background/40 p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <StatusLine update={update} />
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <HubLink href={url}>
              {repo} <ExternalLink className="size-3" />
            </HubLink>
            <span>
              {revision ? 'Downloaded' : 'File from'} {formatDate(since)}
            </span>
            {revision && (
              <span className="font-mono" title={revision}>
                {shortSha(revision)}
                {status === 'outdated' && latest && ` → ${shortSha(latest)}`}
              </span>
            )}
          </p>
        </div>
        {status === 'outdated' && <UpdateAction update={update} />}
        {status === 'unverified' && <VerifyAction path={update.path} bytes={fileBytes} />}
      </div>
      {update.restart && (
        <p className="text-xs text-warning">
          The running server still has the previous version loaded. Restart to use the new version.
        </p>
      )}
      {update.error && status !== 'unavailable' && (
        <p className="text-xs text-muted-foreground">Last check failed: {update.error}</p>
      )}
      {(status === 'outdated' || status === 'unverified') && (
        <Commits key={`${update.path}@${latest}`} path={update.path} />
      )}
    </section>
  );
}

function StatusLine({ update }: { update: ModelUpdate }) {
  switch (update.status) {
    case 'outdated':
      return <p className="font-medium">A new version is on Hugging Face</p>;
    case 'current':
      return (
        <p className="flex items-center gap-1.5">
          <Check className="size-4" /> Up to date
        </p>
      );
    case 'unverified':
      return (
        <div>
          <p className="font-medium">Not verified</p>
          <p className="text-xs text-muted-foreground">
            Same size as on Hugging Face, but llama-webui did not download it: its content may differ.
          </p>
        </div>
      );
    case 'removed':
      return <p className="font-medium">No longer in the repository</p>;
    case 'unavailable':
      return <p className="text-muted-foreground">Could not check for updates: {update.error}</p>;
  }
}

/** The update's button, or its progress once it is in the queue. */
function UpdateAction({ update }: { update: ModelUpdate }) {
  const queue = useDownloads((s) => s.update);
  const cancel = useDownloads((s) => s.cancel);
  const item = useDownloads((s) => s.items.find((i) => isDownloadActive(i.status) && downloadPath(i) === update.path));
  const [asking, setAsking] = useState(false);
  if (item) {
    return (
      <div className="flex w-full flex-col gap-1.5">
        {item.status === 'queued' ? (
          <p className="text-xs text-muted-foreground">Queued · {formatBytes(item.totalBytes)}</p>
        ) : (
          <Running item={item} />
        )}
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            The current version stays in place until the new one is ready.
          </p>
          <Button size="xs" variant="ghost" onClick={() => void cancel(item.id)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <Button
      size="sm"
      disabled={asking}
      onClick={() => {
        setAsking(true);
        void queue(update.path).finally(() => setAsking(false));
      }}
    >
      <ArrowUp /> Update · {formatBytes(update.downloadBytes)}
    </Button>
  );
}

/** Reads the whole model to compute its sha256. */
function VerifyAction({ path, bytes }: { path: string; bytes: number }) {
  const verify = useModelUpdates((s) => s.verify);
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={busy}
      title={`Reads the ${formatBytes(bytes)} of the model to compute its SHA-256`}
      onClick={() => {
        setBusy(true);
        void verify(path).finally(() => setBusy(false));
      }}
    >
      <ShieldCheck /> {busy ? `Reading ${formatBytes(bytes)}…` : 'Verify'}
    </Button>
  );
}

/** The commits of the repository since the model was downloaded, the last one that changed its files first. */
function Commits({ path }: { path: string }) {
  const read = useModelUpdates((s) => s.commits);
  const [history, setHistory] = useState<ModelCommits | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    read(path, ac.signal).then(
      (h) => !ac.signal.aborted && setHistory(h),
      (e: unknown) => !ac.signal.aborted && setError(errorMessage(e)),
    );
    return () => ac.abort();
  }, [path, read]);

  if (error) return <p className="text-xs text-muted-foreground">Could not list the commits: {error}</p>;
  if (!history) return <Skeleton className="h-16" />;
  const { commits, more, url } = history;
  // Often far down the list, among commits of the repository's other files.
  const change = commits.find((c) => c.touchesModel);
  if (commits.length === 0) return <p className="text-xs text-muted-foreground">No commits since then.</p>;
  return (
    <div className="flex flex-col gap-1.5">
      {change && (
        <>
          <h3 className="text-xs text-muted-foreground">Last change to this model</h3>
          <ul>
            <CommitRow commit={change} url={url} />
          </ul>
        </>
      )}
      <h3 className="text-xs text-muted-foreground">
        {more && 'Last '}
        {commits.length} {plural(commits.length, 'commit')} to the repository since then
      </h3>
      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto pr-2">
        {commits.map((c) => (
          <CommitRow key={c.id} commit={c} url={url} />
        ))}
      </ul>
      {more && (
        <p className="text-xs">
          <HubLink href={`${url}/commits/main`}>
            View all on Hugging Face <ExternalLink className="size-3" />
          </HubLink>
        </p>
      )}
    </div>
  );
}

function CommitRow({ commit, url }: { commit: ModelCommit; url: string }) {
  const date = new Date(commit.date);
  return (
    <li className="flex items-baseline gap-2 text-xs">
      <a
        className="min-w-0 truncate underline-offset-2 hover:underline"
        href={`${url}/commit/${commit.id}`}
        title={commit.title}
        target="_blank"
        rel="noreferrer"
      >
        {commit.title || shortSha(commit.id)}
      </a>
      <span className="ml-auto shrink-0 text-muted-foreground">
        {commit.author && `${commit.author} · `}
        {Number.isNaN(date.getTime()) ? '' : formatDate(date)}
      </span>
    </li>
  );
}
