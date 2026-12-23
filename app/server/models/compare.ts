import { HF_REPO_RE, type HfFile, type ModelEntry } from '@llama-webui/shared';
import { Array as Arr, Option, String as Str } from 'effect';
import type { ModelSource } from './ModelSourcesRepo.ts';

/** A file of a model as it is on disk now. */
export interface FileOnDisk {
  /** Absolute path. */
  readonly path: string;
  readonly size: number;
  /** Modification time (ms). */
  readonly mtime: number;
}

/** A file of a model whose repository is known. */
export interface TrackedFile extends FileOnDisk {
  /** Its path in the repository. */
  readonly repoPath: string;
  /** The sha256 of its content; null when the app never read it whole. */
  readonly sha256: string | null;
}

/** Where a model comes from. */
export interface Origin {
  readonly repo: string;
  /** The folder of the repository's files. */
  readonly dir: string;
  /** The app downloaded or verified one of its files; else the repository is only what its folder names. */
  readonly recorded: boolean;
  /** The commit it was last downloaded at; null when unknown. */
  readonly revision: string | null;
  /** When it was downloaded, else its modification time (ms). */
  readonly since: number;
  /** Its files, the first shard first. */
  readonly files: Arr.NonEmptyReadonlyArray<TrackedFile>;
}

/** Whether `source` still tells what `file` is: the file has not been written since it was recorded. */
const holds = (source: ModelSource, file: FileOnDisk): boolean =>
  source.size === file.size && (source.mtime === null || source.mtime === file.mtime);

/** The repository `<org>/<name>` that the first two folders of `relPath` name, and its folder under `root`. */
const folderOf = (root: string, relPath: string): Option.Option<{ readonly repo: string; readonly dir: string }> => {
  const [org, name, ...rest] = Str.split(relPath, '/');
  const repo = `${org}/${name}`;
  return Arr.isArrayNonEmpty(rest) && HF_REPO_RE.test(repo)
    ? Option.some({ repo, dir: `${root}/${repo}` })
    : Option.none();
};

/**
 * Where a model comes from: the repository recorded for one of its files, else the one its folder names. None when
 * neither tells, or when a file of the model is outside the repository's folder. `root` has no trailing slash.
 */
export const originOf = (options: {
  readonly root: string;
  readonly entry: Pick<ModelEntry, 'relPath'>;
  readonly files: Arr.NonEmptyReadonlyArray<FileOnDisk>;
  readonly sources: ReadonlyMap<string, ModelSource>;
}): Option.Option<Origin> => {
  const { root, entry, files, sources } = options;
  const sourceOf = (file: FileOnDisk): Option.Option<ModelSource> =>
    Option.fromUndefinedOr(sources.get(file.path)).pipe(Option.filter((source) => holds(source, file)));
  const recorded = Option.flatMap(Arr.head(Arr.getSomes(Arr.map(files, sourceOf))), (source) =>
    Str.endsWith(`/${source.repoPath}`)(source.path)
      ? Option.some({ repo: source.repo, dir: Str.slice(0, -source.repoPath.length - 1)(source.path) })
      : Option.none(),
  );
  const place = Option.orElse(recorded, () => folderOf(root, entry.relPath));
  if (Option.isNone(place)) return Option.none();
  const { repo, dir } = place.value;
  if (!Arr.every(files, (file) => Str.startsWith(`${dir}/`)(file.path))) return Option.none();

  const known = Arr.map(files, (file) => Option.filter(sourceOf(file), (source) => source.repo === repo));
  const newest = Arr.reduce(Arr.getSomes(known), Option.none<ModelSource>(), (best, source) =>
    Option.exists(best, (b) => b.downloadedAt >= source.downloadedAt) ? best : Option.some(source),
  );
  // One file whose content is of no known commit: the model as a whole is of none.
  const whole = Arr.every(known, (source) => !Option.exists(source, (s) => s.revision === null));
  const first = Arr.headNonEmpty(files);
  return Option.some({
    repo,
    dir,
    recorded: Option.isSome(newest),
    revision: whole
      ? newest.pipe(
          Option.map((source) => source.revision),
          Option.getOrNull,
        )
      : null,
    since: Option.match(newest, { onNone: () => Math.floor(first.mtime), onSome: (source) => source.downloadedAt }),
    files: Arr.map(files, (file) => ({
      ...file,
      repoPath: Str.slice(dir.length + 1)(file.path),
      sha256: Option.flatMapNullishOr(
        Option.fromUndefinedOr(sources.get(file.path)).pipe(
          Option.filter((source) => source.repo === repo && holds(source, file)),
        ),
        (source) => source.sha256,
      ).pipe(Option.getOrNull),
    })),
  });
};

/** What the comparison of a model with its repository says; `files`: what an update downloads. */
export interface Comparison {
  readonly status: 'current' | 'outdated' | 'unverified' | 'removed';
  readonly files: ReadonlyArray<HfFile>;
}

type FileStatus = Comparison['status'];

/**
 * A file against the repository's: by sha256 when both are known, else by size (the same size proves nothing:
 * `unverified`, unless the Hub gives no sha256 to compare). A file no longer at its path but whose content is
 * elsewhere in the repository only moved.
 */
const compareFile = (file: TrackedFile, hub: ReadonlyArray<HfFile>): readonly [FileStatus, Option.Option<HfFile>] => {
  const there = Arr.findFirst(hub, (h) => h.path === file.repoPath);
  if (Option.isNone(there)) {
    const moved = file.sha256 !== null && Arr.some(hub, (h) => h.sha256 === file.sha256);
    return [moved ? 'current' : 'removed', Option.none()];
  }
  const { sha256, size } = there.value;
  if (file.sha256 !== null && sha256 !== null) {
    return [file.sha256 === sha256 ? 'current' : 'outdated', there];
  }
  if (file.size !== size) return ['outdated', there];
  return [sha256 === null ? 'current' : 'unverified', there];
};

/**
 * A model against its repository: `removed` as soon as one of its files is (no update can complete it), else
 * `outdated`, then `unverified`, when one of its files is. An update downloads the files that changed, and those never
 * verified: two shards of different versions make a broken model.
 */
export const compareModel = (options: {
  readonly files: ReadonlyArray<TrackedFile>;
  /** The files of the repository. */
  readonly hub: ReadonlyArray<HfFile>;
}): Comparison => {
  const { files, hub } = options;
  const compared = Arr.map(files, (file) => compareFile(file, hub));
  const has = (status: FileStatus) => Arr.some(compared, ([s]) => s === status);
  if (has('removed')) return { status: 'removed', files: [] };
  if (has('outdated')) {
    const changed = Arr.filter(compared, ([status]) => status !== 'current');
    return { status: 'outdated', files: Arr.getSomes(Arr.map(changed, ([, file]) => file)) };
  }
  return { status: has('unverified') ? 'unverified' : 'current', files: [] };
};
