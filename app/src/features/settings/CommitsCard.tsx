import type { LlamaCommit, LlamaCommits } from '@llama-webui/shared';
import { ExternalLink, GitCommitHorizontal } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { FilterChip } from '@/components/FilterChip';
import { GlassCard } from '@/components/glass/GlassCard';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { call, errorMessage } from '@/lib/api';
import { formatDate, formatInt, plural } from '@/lib/format';
import { areaCounts, commitUrl, filterCommits, versionName } from './commits';
import { TargetPicker } from './TargetPicker';

/** The commits between the build in use and the latest one, or the tag chosen. */
export function CommitsCard({ versions }: { versions: string }) {
  const [tag, setTag] = useState<string | null>(null);
  return (
    <GlassCard
      title="Commits"
      icon={GitCommitHorizontal}
      actions={<TargetPicker label="Up to" tag={tag} onSelect={setTag} />}
    >
      <Commits key={`${versions}:${tag ?? ''}`} tag={tag} />
    </GlassCard>
  );
}

function Commits({ tag }: { tag: string | null }) {
  const [list, setList] = useState<LlamaCommits | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    call((api) => api.llamaBuild.commits({ query: tag === null ? {} : { to: tag } }), { signal: ac.signal }).then(
      (found) => !ac.signal.aborted && setList(found),
      (e: unknown) => !ac.signal.aborted && setError(errorMessage(e)),
    );
    return () => ac.abort();
  }, [tag]);

  if (error !== null) return <p className="text-sm text-muted-foreground">Could not list the commits: {error}</p>;
  if (!list) return <Skeleton className="h-64" />;
  if (list.total === 0) {
    return <p className="text-sm text-muted-foreground">Your build is {versionName(list.to)}: no commits between.</p>;
  }
  return <CommitList list={list} />;
}

function CommitList({ list }: { list: LlamaCommits }) {
  const { commits, from, to, older, total } = list;
  const [text, setText] = useState('');
  const [areas, setAreas] = useState<ReadonlySet<string>>(new Set());
  const searched = useDeferredValue(text);
  const counts = useMemo(() => areaCounts(commits), [commits]);
  const shown = useMemo(() => filterCommits(commits, { areas, text: searched }), [commits, areas, searched]);
  const toggle = (area: string) => {
    const next = new Set(areas);
    if (!next.delete(area)) next.add(area);
    setAreas(next);
  };
  const filtered = areas.size > 0 || searched.trim() !== '';

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {older ? (
          <>
            {versionName(to)} is older than your build: it lacks these {formatInt(total)} {plural(total, 'commit')}.
          </>
        ) : (
          <>
            {formatInt(total)} {plural(total, 'commit')} from {versionName(from)} to {versionName(to)}.
          </>
        )}
        {total > commits.length && ` Only the last ${formatInt(commits.length)} are listed.`}
      </p>
      <Input
        type="search"
        aria-label="Search the commits"
        placeholder="Search titles, authors, tags…"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <fieldset aria-label="Areas shown" className="flex min-w-0 flex-wrap gap-1.5">
        {counts.map(({ area, count }) => (
          <FilterChip key={area} label={area} count={count} pressed={areas.has(area)} onClick={() => toggle(area)} />
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {filtered && `${formatInt(shown.length)} of ${formatInt(commits.length)} commits shown`}
      </p>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No commit matches.</p>
      ) : (
        <ul className="-mx-2 flex max-h-112 flex-col overflow-y-auto">
          {shown.map((commit) => (
            <CommitRow key={commit.id} commit={commit} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A commit; one scrolled out of the list is not laid out (there can be 2000). */
function CommitRow({ commit }: { commit: LlamaCommit }) {
  return (
    <li className="shrink-0 [contain-intrinsic-size:auto_none_auto_2.75rem] [content-visibility:auto]">
      <a
        className="group/commit flex flex-col gap-0.5 rounded-md px-2 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        href={commitUrl(commit)}
        target="_blank"
        rel="noreferrer"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="truncate" title={commit.title}>
            {commit.title}
          </span>
          <ExternalLink
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover/commit:opacity-100 group-focus-visible/commit:opacity-100"
          />
          {commit.tag !== null && (
            <Badge variant="outline" className="ml-auto num">
              {commit.tag}
            </Badge>
          )}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {commit.author} · {formatDate(commit.at)}
        </span>
      </a>
    </li>
  );
}
