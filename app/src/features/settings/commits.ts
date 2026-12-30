import { LLAMA_CPP_URL, type LlamaCommit } from '@llama-webui/shared';

/** The area of the commits whose title names none. */
export const OTHER = 'other';

/** How many areas are offered: past them, a search finds the rest. */
const AREAS_SHOWN = 14;

const areasOf = (commit: LlamaCommit): ReadonlyArray<string> => (commit.areas.length > 0 ? commit.areas : [OTHER]);

export interface AreaCount {
  readonly area: string;
  readonly count: number;
}

/** The areas the commits touch, the most frequent first, the commits without one last. */
export function areaCounts(commits: ReadonlyArray<LlamaCommit>): ReadonlyArray<AreaCount> {
  const counts = new Map<string, number>();
  for (const area of commits.flatMap(areasOf)) counts.set(area, (counts.get(area) ?? 0) + 1);
  const other = counts.get(OTHER);
  counts.delete(OTHER);
  const named = [...counts]
    .map(([area, count]) => ({ area, count }))
    .toSorted((a, b) => b.count - a.count || a.area.localeCompare(b.area))
    .slice(0, AREAS_SHOWN);
  return other === undefined ? named : [...named, { area: OTHER, count: other }];
}

/** The commits of one of `areas` (every commit when there is none) whose title, author or tag has every word of `text`. */
export function filterCommits(
  commits: ReadonlyArray<LlamaCommit>,
  { areas, text }: { areas: ReadonlySet<string>; text: string },
): ReadonlyArray<LlamaCommit> {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return commits.filter((commit) => {
    if (areas.size > 0 && !areasOf(commit).some((area) => areas.has(area))) return false;
    const searched = `${commit.title} ${commit.author} ${commit.tag ?? ''}`.toLowerCase();
    return words.every((word) => searched.includes(word));
  });
}

/** The page of a commit on GitHub: its pull request, where the change is explained, else the commit. */
export const commitUrl = (commit: Pick<LlamaCommit, 'id' | 'pr'>): string =>
  commit.pr === null ? `${LLAMA_CPP_URL}/commit/${commit.id}` : `${LLAMA_CPP_URL}/pull/${commit.pr}`;

/** A version in a few characters: `b13811 (533fce6b4)`, as `--version` gives it. */
export const versionName = (version: { readonly id: string; readonly number: number }): string =>
  `b${version.number} (${version.id.slice(0, 9)})`;
