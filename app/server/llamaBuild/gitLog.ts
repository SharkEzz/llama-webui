import type { LlamaCommit } from '@llama-webui/shared';
import { Array as Arr, Option, String as Str } from 'effect';

/** Between the fields of a commit (ASCII unit separator): no title holds one. */
const FIELD = '\x1f';

/** What `git log` is asked for: a commit per NUL-separated record, its tags as `%D` writes them. */
export const LOG_ARGS: ReadonlyArray<string> = [
  '-z',
  '--format=%H%x1f%an%x1f%ct%x1f%s%x1f%D',
  '--decorate-refs=refs/tags/b[0-9]*',
];

const TAG = /(?:^|, )tag: (b\d{1,9})(?:,|$)/;
const PR = /\(#(\d{1,9})\)\s*$/;
/** The prefix of a title: `cuda: …`, `opencl : …`, `ci, tests : …`, `models(granite): …`. */
const PREFIX = /^([^:]{1,40}?)\s*:\s/;

/**
 * What a commit touches, from the prefix llama.cpp's titles start with: `HIP/cuda: …` gives `hip` and `cuda`. A title
 * without a prefix, or a prefix that reads as a sentence, gives none.
 */
export const areasOf = (title: string): ReadonlyArray<string> => {
  const prefix = Option.fromNullishOr(PREFIX.exec(title)?.[1]);
  if (Option.isNone(prefix)) return [];
  const names = Arr.map(Str.split(prefix.value, /[,/&+]/), (part) =>
    Str.toLowerCase(Str.trim(Str.replace(/\(.*$/, '')(part))),
  );
  const areas = Arr.filter(names, Str.isNonEmpty);
  return Arr.some(areas, (area) => Str.split(area, /\s+/).length > 2) ? [] : Arr.dedupe(areas);
};

/** The pull request a title ends with: `… (#36201)`. */
export const prOf = (title: string): number | null => {
  const found = PR.exec(title)?.[1];
  return found === undefined ? null : Number(found);
};

/** The commits of `git log` run with `LOG_ARGS`, in its order; a record of another shape is left out. */
export const parseLog = (output: string): ReadonlyArray<LlamaCommit> =>
  Arr.flatMap(Str.split(output, '\0'), (record) => {
    const [id, author, seconds, title, refs] = Str.split(record, FIELD);
    if (author === undefined || title === undefined || refs === undefined) return [];
    const at = Number(seconds) * 1000;
    if (!Number.isSafeInteger(at)) return [];
    return [{ id, title, areas: areasOf(title), pr: prOf(title), author, at, tag: TAG.exec(refs)?.[1] ?? null }];
  });
