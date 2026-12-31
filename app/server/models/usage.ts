// @effect-diagnostics-next-line nodeBuiltinImport:off FileSystem of effect has no rmdir: an empty folder goes in one step
import { rmdir } from 'node:fs/promises';
import {
  type ModelDeleted,
  type ModelEntry,
  ModelInUse,
  type ModelProfileUse,
  type ModelUsage,
  type ProfileRunning,
} from '@llama-webui/shared';
import { Array as Arr, Effect, FileSystem, Option, Order, Path, String as Str } from 'effect';
import { SqlClient } from 'effect/sql';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { fileDest } from '../hf/paths.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { clearDefaultProfile, refuseRunning } from '../profiles/removeProfile.ts';
import type { SettingsRepo } from '../settings/SettingsRepo.ts';
import { resolveProfilePaths } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { ActiveWrites } from './ActiveWrites.ts';
import { ModelSourcesRepo } from './ModelSourcesRepo.ts';
import { asideOf } from './setAside.ts';

/**
 * Whether a path another part of the app opens is one of `files`: as written (resolved), or once its links are
 * followed (a profile that goes through a symlinked folder). Not the other way: deleting a link leaves its target,
 * and what uses the target.
 */
export const matcher = Effect.fnUntraced(function* (files: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const set = new Set(files);
  return (file: string | null): Effect.Effect<boolean> =>
    file === null
      ? Effect.succeed(false)
      : set.has(paths.resolve(file))
        ? Effect.succeed(true)
        : fs.realPath(file).pipe(
            Effect.map((real) => set.has(real)),
            Effect.orElseSucceed(() => false),
          );
});

/** Whether a benchmark in progress (a run or a running sweep) opens one of `files`. */
export const benchUses = Effect.fn('models.benchUses')(function* (files: ReadonlyArray<string>) {
  const runner = yield* BenchRunner;
  const uses = yield* matcher(files);
  const opened = yield* runner.files;
  const found = yield* Effect.findFirst(opened, (file) => uses(file));
  return Option.isSome(found);
});

/** Where a download writes `file` in `dir`; none for a path that leaves `dir` (refused when it was queued). */
const destOf = (paths: Path.Path, dir: string, file: string) => fileDest(paths.resolve(dir), file).pipe(Effect.option);

/**
 * What deleting the model would remove (its files, the profiles that open it, as their model checked first, then as
 * their projector, then as their draft model) and why it is refused now (`blocked`), in this order: the server
 * llama-webui runs opens it, a benchmark in progress (a run or a running sweep) opens it, or a download in progress
 * writes one of its files.
 */
export const modelUsage = Effect.fn('models.modelUsage')(function* (
  entry: ModelEntry,
): Effect.fn.Return<
  ModelUsage,
  never,
  ProfilesRepo | Supervisor | BenchRunner | ActiveWrites | FileSystem.FileSystem | Path.Path
> {
  const profiles = yield* ProfilesRepo;
  const supervisor = yield* Supervisor;
  const runner = yield* BenchRunner;
  const writes = yield* ActiveWrites;
  const paths = yield* Path.Path;
  const uses = yield* matcher(entry.files);
  /** Whether one of `files` is one of the model's. */
  const usesAny = (files: ReadonlyArray<string | null>) =>
    Effect.findFirst(files, (file) => uses(file)).pipe(Effect.map(Option.isSome));
  const all = yield* profiles.list;
  const opened = yield* Effect.forEach(all, (profile) =>
    Effect.map(resolveProfilePaths(profile), (resolved) => ({ profile, ...resolved })),
  );

  const roles = yield* Effect.forEach(opened, ({ profile, model, mmproj, draft }) =>
    Effect.gen(function* () {
      const { id, name } = profile;
      if (yield* uses(model)) return Option.some<ModelProfileUse>({ id, name, role: 'model' });
      if (yield* uses(mmproj)) return Option.some<ModelProfileUse>({ id, name, role: 'mmproj' });
      if (yield* uses(draft)) return Option.some<ModelProfileUse>({ id, name, role: 'draft' });
      return Option.none<ModelProfileUse>();
    }),
  );

  const used = yield* supervisor.profilesInUse;
  // The profile of the server llama-webui runs or launches, when it opens the model.
  const running = yield* Effect.filter(
    Arr.filter(opened, ({ profile }) => used.includes(profile.id)),
    ({ model, mmproj, draft }) => usesAny([model, mmproj, draft]),
  );
  /** Without the running server: a benchmark in progress first, then a download. */
  const otherUse = Effect.gen(function* () {
    const benchFiles = yield* runner.files;
    if (yield* usesAny(benchFiles)) return 'A benchmark in progress uses it';
    const items = yield* writes.active;
    const resolvedDests = yield* Effect.forEach(
      Arr.flatMap(items, (item) => Arr.map(item.files, (file) => ({ dir: item.dir, file: file.path }))),
      ({ dir, file }) => destOf(paths, dir, file),
    );
    const dests = Arr.getSomes(resolvedDests);
    const written = yield* usesAny(dests);
    return written ? 'A download in progress writes it' : null;
  });
  const blocked = yield* Arr.match(running, {
    onEmpty: () => otherUse,
    onNonEmpty: ([{ profile }]) =>
      Effect.succeed(`The running server uses it (profile “${profile.name}”): stop it first`),
  });

  return {
    path: entry.path,
    files: entry.files,
    fileBytes: entry.fileBytes,
    profiles: Arr.getSomes(roles),
    blocked,
  };
});

/** Deepest first: a folder goes before its parent. */
const deepestFirst = Order.flip(Order.mapInput(Order.Number, (dir: string) => dir.length));

/**
 * The folders between each of `files` and `root` (both excluded), deepest first. A folder that is left empty once the
 * files are gone is removed; the models folder itself never is.
 */
const foldersUnder = (paths: Path.Path, root: string, files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const base = `${paths.resolve(root)}${paths.sep}`;
  const dirs = new Set<string>();
  for (const file of files) {
    for (let dir = paths.dirname(paths.resolve(file)); Str.startsWith(base)(dir); dir = paths.dirname(dir)) {
      dirs.add(dir);
    }
  }
  return Arr.sort(Arr.fromIterable(dirs), deepestFirst);
};

/**
 * Removes the folders between each of `files` (gone by now) and `root` that are left empty, deepest first: shard
 * subfolders, a repository's, its organization's. A folder that still holds something (or can no longer be read) is
 * kept; `root` (the models folder) never goes. The removal is `rmdir`, which the system refuses for a folder that is
 * not empty: one a download fills in the meantime is kept, with what it holds (a check then a recursive removal could
 * delete a file written in between).
 */
export const removeEmptyFolders = Effect.fn('models.removeEmptyFolders')(function* (
  root: string,
  files: ReadonlyArray<string>,
) {
  const paths = yield* Path.Path;
  yield* Effect.forEach(
    foldersUnder(paths, root, files),
    (dir) => Effect.promise(() => rmdir(dir).catch(() => undefined)),
    { discard: true },
  );
});

/**
 * Removes all of `files` or none (a link: the link only): each is first renamed aside, in its own folder, and they are
 * removed only once every rename succeeded. A rename that fails puts back the files already set aside, then is a
 * defect; a file already gone is skipped. A model of several files (shards, a projector) is never left in part. Not to
 * be interrupted: `deleteModel` runs it whole, and the next start restores what a kill left aside (`setAside.ts`).
 */
const removeAllOrNone = Effect.fnUntraced(function* (files: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const aside: Array<readonly [file: string, aside: string]> = [];
  const putBack = Effect.forEach(aside, ([file, moved]) => Effect.ignore(fs.rename(moved, file)), { discard: true });
  for (const file of files) {
    const moved = asideOf(paths, file);
    const renamed = yield* fs.rename(file, moved).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === 'NotFound',
        () => Effect.succeed(false),
      ),
      Effect.tapError(() => putBack),
      Effect.orDie,
    );
    if (renamed) aside.push([file, moved]);
  }
  yield* Effect.forEach(aside, ([, moved]) => Effect.orDie(fs.remove(moved, { force: true })), { discard: true });
});

/**
 * Deletes a model the scan found: refused (409) while it is used (`blocked`); then, in one SQL transaction, with
 * `deleteProfiles` the profiles that open it (the running server's refused, 409), then its files, all or none
 * (`removeAllOrNone`); then the folders left empty up to `root`, and the default profile setting when it named a
 * deleted profile. A file that cannot be removed is a defect (500) that rolls the profiles back and leaves every file
 * of the model in place: no profile is lost for a model still on disk, and no file for a profile kept. Once begun, it
 * goes to its end: a client that leaves (its page closed) interrupts nothing.
 */
export const deleteModel = Effect.fn('models.deleteModel')(function* (options: {
  readonly entry: ModelEntry;
  readonly root: string;
  readonly deleteProfiles: boolean;
}): Effect.fn.Return<
  ModelDeleted,
  ModelInUse | ProfileRunning,
  | ProfilesRepo
  | SettingsRepo
  | Supervisor
  | BenchRunner
  | ActiveWrites
  | ModelSourcesRepo
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
> {
  const { entry, root, deleteProfiles } = options;
  const sql = yield* SqlClient.SqlClient;
  const profiles = yield* ProfilesRepo;
  const sources = yield* ModelSourcesRepo;
  const usage = yield* modelUsage(entry);
  if (usage.blocked !== null) return yield* ModelInUse.make({ message: usage.blocked });

  const ids = deleteProfiles ? Arr.map(usage.profiles, (profile) => profile.id) : [];
  yield* Effect.gen(function* () {
    yield* Effect.gen(function* () {
      // A profile deleted meanwhile is gone all the same.
      yield* Effect.forEach(
        ids,
        (id) =>
          refuseRunning(id).pipe(
            Effect.andThen(profiles.remove(id)),
            Effect.catchTag('ProfileNotFound', () => Effect.void),
          ),
        { discard: true },
      );
      yield* sources.forget(entry.files);
      yield* removeAllOrNone(entry.files);
    }).pipe(sql.withTransaction, Effect.catchTag('SqlError', Effect.die));
    yield* removeEmptyFolders(root, entry.files);
    yield* clearDefaultProfile(ids);
  }).pipe(Effect.uninterruptible);
  return { deletedFiles: entry.files, deletedProfiles: ids };
});
