import {
  activeProfileId,
  type HfFile,
  type ModelCommit,
  type ModelCommits,
  type ModelEntry,
  type ModelNotFound,
  type ModelUpdate,
  type ModelUpdates as ModelUpdatesReply,
  ModelUntracked,
  ModelUpToDate,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Ref,
  Semaphore,
  Stream,
} from 'effect';
import { sha256 } from '../downloads/hash.ts';
import { COMMITS_LIMIT, HfClient, type HubError, type RepoFiles } from '../hf/HfClient.ts';
import type { NewDownload } from '../hf/repo.ts';
import { hfEndpoint } from '../hf/token.ts';
import { groupRepoFiles } from '../hf/variants.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { resolveProfilePaths } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { findEntry, modelsRoot } from './access.ts';
import { compareModel, type FileOnDisk, type Origin, originOf } from './compare.ts';
import type { GgufReader } from './GgufReader.ts';
import type { ModelCacheRepo } from './ModelCacheRepo.ts';
import { ModelSourcesRepo } from './ModelSourcesRepo.ts';
import { scanModels } from './scan.ts';
import { matcher } from './usage.ts';

/** How long a repository read is good for, and how long a failure waits before the page's next look asks again. */
const FRESH: Duration.Input = '6 hours';
const FAILED: Duration.Input = '5 minutes';
/** How many repositories are read at once. */
const CONCURRENCY = 4;

const MiB = 1024 * 1024;

/** What the last reads of a repository gave: its files (kept when a later read fails), and the last failure. */
interface Known {
  readonly read: Option.Option<{ readonly at: number; readonly repo: RepoFiles }>;
  readonly failed: Option.Option<{ readonly at: number; readonly error: HubError }>;
}
const UNKNOWN: Known = { read: Option.none(), failed: Option.none() };

/** A model of the folder whose repository is known. */
interface Tracked {
  readonly entry: ModelEntry;
  readonly origin: Origin;
}

const untracked = () => ModelUntracked.make({ message: 'No Hugging Face repository is known for this model' });

/**
 * The updates of the models of the models folder: each compared by sha256 with the repository it was downloaded from
 * (`ModelSourcesRepo`), or with the one its folder names. The repositories read are kept in memory; the comparison is
 * made again on each call, so a model just updated is `current` without another request.
 */
export class ModelUpdates extends Context.Service<
  ModelUpdates,
  {
    /**
     * The models and what the Hub has of them. The repositories not read for 6 h (or whose last read failed 5 min ago)
     * are read first, unless the `checkModelUpdates` setting is off. Only those a model was downloaded from (or
     * verified against): the name of a folder, which may be private, goes to the Hub on `check` only. Never fails: a repository that cannot be read
     * keeps what it last gave, else its models are `unavailable`.
     */
    readonly list: Effect.Effect<ModelUpdatesReply>;
    /** `list`, asked for by a person: every repository read again, those only a folder names too, whatever the setting. */
    readonly check: Effect.Effect<ModelUpdatesReply>;
    /** The commits of the repository of the model at `path` since it was downloaded. */
    readonly commits: (path: string) => Effect.Effect<ModelCommits, ModelNotFound | ModelUntracked | HubError>;
    /** Reads the files of the model whose content is unknown, records their sha256, and compares the model again. */
    readonly verify: (path: string) => Effect.Effect<ModelUpdate, ModelNotFound | ModelUntracked | HubError>;
    /** What an update of the model downloads, at the last commit of its repository (read again now). */
    readonly input: (
      path: string,
    ) => Effect.Effect<
      { readonly entry: ModelEntry; readonly input: NewDownload },
      ModelNotFound | ModelUntracked | ModelUpToDate | HubError
    >;
  }
>()('@llama-webui/app/server/models/ModelUpdates') {
  static readonly layerWith = (options: {
    readonly fresh: Duration.Input;
    readonly failed: Duration.Input;
  }): Layer.Layer<
    ModelUpdates,
    never,
    | HfClient
    | ModelSourcesRepo
    | SettingsRepo
    | ProfilesRepo
    | Supervisor
    | GgufReader
    | ModelCacheRepo
    | FileSystem.FileSystem
    | Path.Path
  > =>
    Layer.effect(
      ModelUpdates,
      Effect.gen(function* () {
        const client = yield* HfClient;
        const sources = yield* ModelSourcesRepo;
        const settings = yield* SettingsRepo;
        const profiles = yield* ProfilesRepo;
        const supervisor = yield* Supervisor;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const context = yield* Effect.context<
          SettingsRepo | GgufReader | ModelCacheRepo | FileSystem.FileSystem | Path.Path
        >();
        const freshMs = Duration.toMillis(Duration.fromInputUnsafe(options.fresh));
        const failedMs = Duration.toMillis(Duration.fromInputUnsafe(options.failed));

        const known = yield* Ref.make<ReadonlyMap<string, Known>>(new Map());
        /** One check at a time: a second page that opens finds what the first one read. */
        const checks = yield* Semaphore.make(1);
        /** One verification at a time: each reads whole files from the disk. */
        const verifications = yield* Semaphore.make(1);

        const knownOf = (repo: string) =>
          known.pipe(
            Ref.get,
            Effect.map((map) => map.get(repo) ?? UNKNOWN),
          );

        /** Reads repository `id` at its last commit, and keeps the answer or the failure. */
        const read = Effect.fnUntraced(function* (id: string) {
          const keep = (change: (at: number) => (before: Known) => Known) =>
            Effect.flatMap(Clock.currentTimeMillis, (at) =>
              Ref.update(known, (map) => new Map(map).set(id, change(at)(map.get(id) ?? UNKNOWN))),
            );
          return yield* client.repoFiles(id, 'main').pipe(
            Effect.tap((repo) => keep((at) => () => ({ read: Option.some({ at, repo }), failed: Option.none() }))),
            Effect.tapError((error) => keep((at) => (before) => ({ ...before, failed: Option.some({ at, error }) }))),
          );
        });

        /** Repository `id` as it was last read, else read now. */
        const readOnce = Effect.fnUntraced(function* (id: string) {
          const before = yield* knownOf(id);
          return Option.isSome(before.read) ? before.read.value.repo : yield* read(id);
        });

        /** Where the model `entry` comes from; none for one whose files cannot be read. */
        const trackedOf = Effect.fnUntraced(function* (model: {
          readonly root: string;
          readonly entry: ModelEntry;
          readonly recorded: Effect.Success<ModelSourcesRepo['Service']['all']>;
        }) {
          const { root, entry, recorded } = model;
          const files = yield* Effect.forEach(entry.files, (path) =>
            Effect.option(fs.stat(path)).pipe(
              Effect.map(
                Option.map((info): FileOnDisk => ({
                  path,
                  size: Number(info.size),
                  mtime: Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() }),
                })),
              ),
            ),
          );
          const found = Arr.getSomes(files);
          if (!entry.ok || found.length !== files.length || !Arr.isArrayNonEmpty(found)) return Option.none<Tracked>();
          const origin = originOf({
            root,
            entry,
            files: found,
            sources: new Map(Arr.map(recorded, (source) => [source.path, source])),
          });
          return Option.map(origin, (o): Tracked => ({ entry, origin: o }));
        });

        const scan = Effect.gen(function* () {
          const { dir } = yield* modelsRoot;
          const models = yield* scanModels(dir);
          return { root: paths.resolve(dir), dir, models };
        }).pipe(Effect.provideContext(context));

        /** Every model of the folder whose repository is known. */
        const allTracked = Effect.gen(function* () {
          const { root, models } = yield* scan;
          const recorded = yield* sources.all;
          const found = yield* Effect.forEach(models, (entry) => trackedOf({ root, entry, recorded }));
          return Arr.getSomes(found);
        });

        /** The model at `path`, its repository known. */
        const trackedAt = Effect.fnUntraced(function* (path: string) {
          const { root, dir, models } = yield* scan;
          const entry = yield* findEntry({ models, root: dir, path }).pipe(Effect.provideService(Path.Path, paths));
          const recorded = yield* sources.all;
          const tracked = yield* trackedOf({ root, entry, recorded });
          return yield* Effect.fromOption(tracked).pipe(Effect.mapError(untracked));
        });

        /**
         * When the running server loaded its model, and what tells the files it opened; none when it holds no model (a
         * sleeping server reads the files again when it wakes).
         */
        const loaded = Effect.gen(function* () {
          const state = yield* supervisor.state;
          if (state.kind !== 'ready') return Option.none();
          const all = yield* profiles.list;
          const profile = Arr.findFirst(all, (p) => p.id === activeProfileId(state));
          if (Option.isNone(profile)) return Option.none();
          const { model, mmproj, draft } = yield* resolveProfilePaths(profile.value);
          return Option.some({ since: state.since, files: [model, mmproj, draft] });
        }).pipe(Effect.provideContext(context));

        /** The model against what is known of its repository; none when nothing is, or when it is not one of the Hub. */
        const updateOf = Effect.fnUntraced(function* ({ entry, origin }: Tracked) {
          const { read: last, failed } = yield* knownOf(origin.repo);
          const endpoint = yield* hfEndpoint;
          const running = yield* loaded;
          const restart =
            Option.isSome(running) && origin.recorded && origin.since > running.value.since
              ? yield* matcher(entry.files).pipe(
                  Effect.flatMap((uses) => Effect.findFirst(running.value.files, (file) => uses(file))),
                  Effect.map(Option.isSome),
                  Effect.provideContext(context),
                )
              : false;
          const base = {
            path: entry.path,
            repo: origin.repo,
            url: `${endpoint}/${origin.repo}`,
            revision: origin.revision,
            since: origin.since,
            restart,
            error: failed.pipe(
              Option.map(({ error }) => error.message),
              Option.getOrNull,
            ),
          };
          if (Option.isNone(last)) {
            // A folder that only looks like a repository: not a model of the Hub.
            const guess = !origin.recorded && Option.exists(failed, ({ error }) => error._tag === 'HfNotFound');
            return Option.isNone(failed) || guess
              ? Option.none<ModelUpdate>()
              : Option.some<ModelUpdate>({ ...base, status: 'unavailable', latest: null, downloadBytes: 0 });
          }
          const { repo } = last.value;
          const { status, files } = compareModel({ files: origin.files, hub: repo.files });
          // A file the app did not download and the repository never had, as far as the app knows.
          if (status === 'removed' && !origin.recorded) return Option.none<ModelUpdate>();
          return Option.some<ModelUpdate>({
            ...base,
            repo: repo.id,
            url: `${endpoint}/${repo.id}`,
            status,
            latest: repo.sha,
            downloadBytes: Arr.reduce(files, 0, (sum, file) => sum + file.size),
          });
        });

        const reposOf = (tracked: ReadonlyArray<Tracked>) => Arr.dedupe(Arr.map(tracked, ({ origin }) => origin.repo));

        /**
         * The comparison of every model, once the repositories `due` tells have been read again: among all of them with
         * `guesses`, else among those recorded for a model.
         */
        const compared = Effect.fnUntraced(function* (which: {
          readonly guesses: boolean;
          readonly due: (known: Known, now: number) => boolean;
        }) {
          const { guesses, due } = which;
          const tracked = yield* allTracked;
          const repos = reposOf(tracked);
          const asked = guesses ? repos : reposOf(Arr.filter(tracked, ({ origin }) => origin.recorded));
          yield* Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const map = yield* Ref.get(known);
            const stale = Arr.filter(asked, (repo) => due(map.get(repo) ?? UNKNOWN, now));
            yield* Effect.forEach(stale, (repo) => Effect.ignore(read(repo)), {
              concurrency: CONCURRENCY,
              discard: true,
            });
          }).pipe(Semaphore.withPermits(checks, 1));
          const updates = yield* Effect.forEach(tracked, updateOf);
          const map = yield* Ref.get(known);
          const times = Arr.getSomes(
            Arr.map(repos, (repo) => Option.map((map.get(repo) ?? UNKNOWN).read, ({ at }) => at)),
          );
          const reply: ModelUpdatesReply = {
            checkedAt: Arr.isArrayNonEmpty(times) ? Arr.min(times, Order.Number) : null,
            models: Arr.getSomes(updates),
          };
          return reply;
        });

        const older = (at: Option.Option<{ readonly at: number }>, ms: number, now: number) =>
          Option.match(at, { onNone: () => true, onSome: (last) => now - last.at >= ms });

        const list = Effect.gen(function* () {
          const { checkModelUpdates } = yield* settings.get;
          return yield* compared({
            guesses: false,
            due: (repo, now) =>
              checkModelUpdates && older(repo.read, freshMs, now) && older(repo.failed, failedMs, now),
          });
        }).pipe(Effect.withSpan('ModelUpdates.list'));

        const check = compared({ guesses: true, due: () => true }).pipe(Effect.withSpan('ModelUpdates.check'));

        const commits = Effect.fn('ModelUpdates.commits')(function* (path: string) {
          const { origin } = yield* trackedAt(path);
          const repo = yield* readOnce(origin.repo);
          const endpoint = yield* hfEndpoint;
          const [all, touching] = yield* Effect.all(
            [
              client.commits(repo.id),
              // Only marks a commit of the list: the list is worth showing without it.
              client
                .lastCommits(
                  repo.id,
                  Arr.map(origin.files, (file) => file.repoPath),
                )
                .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
            ],
            { concurrency: 2 },
          );
          const at = Arr.findFirstIndex(all, (commit) => commit.id === origin.revision);
          // Unknown, older than the list, or rewritten since: the date tells.
          const after = (commit: { readonly date: string }) =>
            Option.exists(DateTime.make(commit.date), (date) => DateTime.toEpochMillis(date) > origin.since);
          const since = Option.match(at, {
            onNone: () => Arr.filter(all, after),
            onSome: (index) => Arr.take(all, index),
          });
          const reply: ModelCommits = {
            repo: repo.id,
            url: `${endpoint}/${repo.id}`,
            commits: Arr.map(since, (commit): ModelCommit => ({
              ...commit,
              touchesModel: Arr.contains(touching, commit.id),
            })),
            more: Option.isNone(at) && since.length === COMMITS_LIMIT,
          };
          return reply;
        });

        /** The sha256 of a file, read from the disk. */
        const hashOf = Effect.fnUntraced(function* (path: string) {
          const hasher = sha256();
          yield* fs
            .stream(path, { chunkSize: MiB })
            .pipe(Stream.runForEach((chunk) => Effect.sync(() => hasher.update(chunk))));
          return hasher.hex();
        });

        const verify = Effect.fn('ModelUpdates.verify')(
          function* (path: string) {
            const { entry, origin } = yield* trackedAt(path);
            const repo = yield* readOnce(origin.repo);
            for (const file of origin.files) {
              const hub = Arr.findFirst(repo.files, (h: HfFile) => h.path === file.repoPath);
              // Another size is another content: nothing to read to know it.
              if (file.sha256 !== null || !Option.exists(hub, (h) => h.sha256 !== null && h.size === file.size))
                continue;
              // A file that goes away meanwhile is a defect: the next look does not list it.
              const digest = yield* Effect.orDie(hashOf(file.path));
              yield* sources.put({
                path: file.path,
                repo: origin.repo,
                revision: Option.exists(hub, (h) => h.sha256 === digest) ? repo.sha : null,
                repoPath: file.repoPath,
                size: file.size,
                sha256: digest,
                mtime: file.mtime,
                downloadedAt: Math.floor(file.mtime),
              });
            }
            const now = yield* trackedAt(entry.path);
            const update = yield* updateOf(now);
            return yield* Effect.fromOption(update).pipe(Effect.mapError(untracked));
          },
          Semaphore.withPermits(verifications, 1),
        );

        const input = Effect.fn('ModelUpdates.input')(function* (path: string) {
          const { entry, origin } = yield* trackedAt(path);
          const repo = yield* read(origin.repo);
          const { status, files } = compareModel({ files: origin.files, hub: repo.files });
          const key = Arr.headNonEmpty(origin.files).repoPath;
          const { variants, projectors, drafts } = groupRepoFiles(repo.files);
          const variant = Arr.findFirst(Arr.flatten([variants, projectors, drafts]), (v) => v.key === key);
          if (status === 'removed') return yield* ModelUpToDate.make({ message: `No longer in ${repo.id}` });
          if (status !== 'outdated' || Option.isNone(variant)) {
            return yield* ModelUpToDate.make({ message: 'Already up to date' });
          }
          const { name, quant, kind } = variant.value;
          const made: NewDownload = {
            repo: repo.id,
            revision: repo.sha,
            key,
            name,
            quant,
            kind,
            dir: origin.dir,
            files,
            replaces: true,
          };
          return { entry, input: made };
        });

        return ModelUpdates.of({ list, check, commits, verify, input });
      }),
    );

  static readonly layer = ModelUpdates.layerWith({ fresh: FRESH, failed: FAILED });
}
