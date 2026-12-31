import {
  AlreadyQueued,
  DiskFull,
  type DownloadItem,
  type DownloadList,
  type DownloadLive,
  DownloadNotFound,
  fmtBytes,
  GiB,
  isDownloadActive,
  NotFinished,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Metric,
  Option,
  Order,
  Path,
  Predicate,
  Ref,
  Semaphore,
  SynchronizedRef,
} from 'effect';
import { fileDest, partPath, sizeOf } from '../hf/paths.ts';
import type { NewDownload } from '../hf/repo.ts';
import { removeEmptyFolders } from '../models/usage.ts';
import { DownloadMetrics } from '../runtime/Metrics.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { WsHub } from '../ws/WsHub.ts';
import { DownloadsRepo, doneBytes } from './DownloadsRepo.ts';
import { freeBytesOf } from './freeSpace.ts';
import {
  RETRY_DELAYS,
  STALL,
  type Transfer,
  type TransferFailed,
  type TransferProgress,
  type TransferServices,
  transferWith,
} from './transfer.ts';

/** An item the queue runs now. */
interface Running {
  readonly id: number;
  /** The item as it started (what a cancel deletes when its worker fails). */
  readonly item: DownloadItem;
  /** Destination paths this item still has to write (checked so no two workers write the same `.part`). */
  readonly dests: ReadonlySet<string>;
  /** Worker fiber running this item in the layer's scope. */
  readonly fiber: Fiber.Fiber<void>;
  /** Completed by `remove`: the worker interrupts the transfer, then deletes what it wrote. */
  readonly canceled: Deferred.Deferred<void>;
  /** What `download-progress` last published for this item. */
  readonly live: DownloadLive;
  /** When the bytes per second were last measured, and the bytes written then. */
  readonly lastEmit: number;
  readonly lastBytes: number;
}

/** What the queue's lock guards: the items running now, keyed by id, and when `download-progress` last went out. */
interface State {
  readonly running: ReadonlyMap<number, Running>;
  readonly lastPublish: number;
}

/** The error saved on an item whose worker failed outside its transfer (the cause is in the log). */
const UNEXPECTED_STOP = 'The download stopped on an unexpected error (see the server log)';

/** How a transfer ended, for the item's status. */
type Outcome =
  | { readonly _tag: 'done' }
  | { readonly _tag: 'canceled' }
  | {
      readonly _tag: 'error';
      readonly message: string;
      readonly code: string;
      /** The cause of a defect, logged with the failure. */
      readonly defect: Option.Option<Cause.Cause<unknown>>;
    };

const byLiveId = Order.mapInput(Order.Number, (live: DownloadLive) => live.id);

const outcomeOf = (exit: Exit.Exit<void, TransferFailed>): Outcome => {
  if (Exit.isSuccess(exit)) return { _tag: 'done' };
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure)) {
    return { _tag: 'error', message: failure.value.message, code: failure.value.code, defect: Option.none() };
  }
  const squashed = Cause.squash(exit.cause);
  const message = squashed instanceof Error ? squashed.message : String(squashed);
  return { _tag: 'error', message, code: 'download-failed', defect: Option.some(exit.cause) };
};

const alreadyQueued = (name: string) => AlreadyQueued.make({ message: `${name} is already in the download queue` });

/**
 * The Hugging Face download queue, in the `downloads` table: up to `maxConcurrentDownloads` (1–5) items at a time,
 * items left `downloading` (a stop, a restart) first, then the oldest queued, never two items sharing a destination
 * file at once. Each status change, and the move of a running item to its next file, is published `download`, the live
 * progress of all running items `download-progress` (empty when none runs), a removal `download-deleted`.
 */
export class Downloads extends Context.Service<
  Downloads,
  {
    /** Every item, oldest first, and the live progress of those running. */
    readonly list: Effect.Effect<DownloadList>;
    /**
     * Queues variants. Files already in place (same size) are left out, a variant with nothing left is skipped (no
     * row); a variant already in the queue (or named twice) is refused, and so is a total the disk cannot take.
     */
    readonly enqueue: (
      inputs: ReadonlyArray<NewDownload>,
    ) => Effect.Effect<ReadonlyArray<DownloadItem>, AlreadyQueued | DiskFull>;
    /** Puts a failed or canceled item back in the queue; its files are checked on disk again when it runs. */
    readonly retry: (
      id: number,
    ) => Effect.Effect<DownloadItem, DownloadNotFound | NotFinished | AlreadyQueued | DiskFull>;
    /**
     * A running item is canceled (its transfer stopped, then what it wrote deleted), a queued one canceled at once
     * (its files deleted: a deletion that fails dies once the item is saved and published `canceled`), any other taken
     * out of the list with its files kept. A cancel deletes only the files the item put in place itself, and
     * leaves a file another item of the list names too.
     */
    readonly remove: (id: number) => Effect.Effect<void, DownloadNotFound>;
    /** Takes the finished items (done, error, canceled) out of the list, their files kept; how many. */
    readonly clear: Effect.Effect<number>;
    /**
     * Re-reads `maxConcurrentDownloads` from settings and starts waiting items if slots opened up. Lowering the limit
     * lets already-running transfers finish without interrupting them.
     */
    readonly configure: Effect.Effect<void>;
  }
>()('@llama-webui/app/server/downloads/Downloads') {
  /**
   * The queue: `freeBytes` tells the free space of a folder's disk (null: unknown, not checked), `marginBytes` is
   * left free on top of the downloads; `retryDelays` and `stall` are the transfer's (the pauses between attempts after
   * a network error, the time without data after which an attempt starts again), `liveEvery` the interval of the
   * progress messages; `transfer` replaces the real one (`transferWith`, on `retryDelays` and `stall`). Workers run in
   * the layer's scope, started by the build (the items left from the last run), `enqueue`, `retry` and `configure`.
   * Its shutdown step interrupts every active transfer and writes nothing: the items stay `downloading`, their `.part`
   * kept, and the next start resumes them.
   */
  static readonly layerWith = (options: {
    readonly freeBytes?: (dir: string) => Effect.Effect<number | null>;
    readonly marginBytes?: number;
    readonly retryDelays?: ReadonlyArray<Duration.Input>;
    readonly stall?: Duration.Input;
    readonly liveEvery?: Duration.Input;
    readonly transfer?: Transfer;
  }): Layer.Layer<Downloads, never, TransferServices | SettingsRepo | WsHub | Shutdown> =>
    Layer.effect(
      Downloads,
      Effect.gen(function* () {
        const repo = yield* DownloadsRepo;
        const settings = yield* SettingsRepo;
        const hub = yield* WsHub;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const shutdown = yield* Shutdown;
        const context = yield* Effect.context<TransferServices>();
        const scope = yield* Effect.scope;
        const freeBytes =
          options.freeBytes ?? ((dir: string) => freeBytesOf(dir).pipe(Effect.provideService(Path.Path, path)));
        const margin = options.marginBytes ?? GiB;
        const liveEveryMs = Duration.toMillis(Duration.fromInputUnsafe(options.liveEvery ?? '250 millis'));
        const transfer =
          options.transfer ??
          transferWith({ retryDelays: options.retryDelays ?? RETRY_DELAYS, stall: options.stall ?? STALL });

        const state = yield* SynchronizedRef.make<State>({ running: new Map(), lastPublish: 0 });
        /** Work or capacity was added since `fill` last looked at the queue: a failing worker still triggers a recheck. */
        const dirty = yield* Ref.make(false);
        /** Set by the shutdown step under the lock: nothing is written or started after it. */
        const closing = yield* Ref.make(false);
        /** `enqueue` and `retry` one at a time: the already-queued and disk space checks see each other's rows. */
        const permits = yield* Semaphore.make(1);
        const serial = Semaphore.withPermits(permits, 1);

        const sizeAt = (file: string) => sizeOf(file).pipe(Effect.provideService(FileSystem.FileSystem, fs));

        const published = (item: DownloadItem) => hub.publish({ type: 'download', payload: item });

        const liveOf = (running: ReadonlyMap<number, Running>): ReadonlyArray<DownloadLive> =>
          Arr.sort(
            Arr.map(Arr.fromIterable(running.values()), (run) => run.live),
            byLiveId,
          );

        const totalBps = (running: ReadonlyMap<number, Running>): number =>
          Arr.reduce(Arr.fromIterable(running.values()), 0, (sum, run) => sum + run.live.bps);

        /** Under the lock: `running` becomes the state, published at once (`download-progress`, the combined speed). */
        const publishLive = Effect.fnUntraced(function* (running: ReadonlyMap<number, Running>) {
          const now = yield* Clock.currentTimeMillis;
          yield* hub.publish({ type: 'download-progress', payload: liveOf(running) });
          yield* Metric.update(DownloadMetrics.bps, totalBps(running));
          return { running, lastPublish: now } satisfies State;
        });

        /** Destination paths an item still has to write. */
        const destsOf = Effect.fnUntraced(function* (item: DownloadItem) {
          const dests = new Set<string>();
          for (const file of item.files) {
            if (file.done) continue;
            const dest = yield* Effect.orDie(fileDest(item.dir, file.path));
            dests.add(dest);
          }
          return dests;
        });

        const overlaps = (dests: ReadonlySet<string>, active: ReadonlySet<string>): boolean => {
          for (const dest of dests) {
            if (active.has(dest)) return true;
          }
          return false;
        };

        /**
         * The files of `files` not in place yet (same size; all of them for an update, which `replaces` those on disk),
         * and the bytes they still need (a `.part` counts).
         */
        const remaining = Effect.fnUntraced(function* <F extends { readonly path: string; readonly size: number }>(
          dir: string,
          files: ReadonlyArray<F>,
          replaces: boolean,
        ) {
          const left: Array<F> = [];
          let bytes = 0;
          for (const file of files) {
            // Checked when the variant was read from the Hub: a path that leaves the folder never gets here.
            const dest = yield* Effect.orDie(fileDest(dir, file.path));
            const placed = yield* sizeAt(dest);
            if (!replaces && Option.contains(placed, file.size)) continue;
            left.push(file);
            const part = yield* sizeAt(partPath(dest));
            bytes +=
              file.size -
              Math.min(
                Option.getOrElse(part, () => 0),
                file.size,
              );
          }
          return { files: left, bytes };
        });

        /** Refuses `need` bytes more when they do not fit next to what the queue still has to write. */
        const checkSpace = Effect.fnUntraced(function* (dir: string, need: number) {
          // What the queue ahead still has to write lands on the same disk most of the time.
          const active = yield* repo.active;
          let total = need;
          for (const item of active) {
            const files = Arr.filter(item.files, (file) => !file.done);
            // Its `.part` files are written already: the free space does not count them.
            total += (yield* remaining(item.dir, files, item.replaces)).bytes;
          }
          const free = yield* freeBytes(dir);
          if (free !== null && free < total + margin) {
            return yield* DiskFull.make({
              message: `Not enough disk space: ${fmtBytes(total)} to download (plus ${fmtBytes(margin)} margin), ${fmtBytes(free)} free`,
            });
          }
        });

        const refuseQueued = Effect.fnUntraced(function* (of: {
          readonly repo: string;
          readonly key: string;
          readonly name: string;
        }) {
          const active = yield* repo.active;
          if (Arr.some(active, (item) => item.repo === of.repo && item.key === of.key)) {
            return yield* alreadyQueued(of.name);
          }
        });

        /**
         * Deletes the `.part` files an update would resume that are of another version (a download that failed at an
         * older commit): resumed, they would end in a checksum mismatch. One that an active item writes stays.
         */
        const dropStaleParts = Effect.fnUntraced(function* (input: NewDownload) {
          const all = yield* repo.list;
          for (const file of input.files) {
            const named = Arr.some(
              all,
              (item) =>
                item.dir === input.dir &&
                Arr.some(
                  item.files,
                  (other) =>
                    other.path === file.path &&
                    (isDownloadActive(item.status) || (item.status === 'error' && other.sha256 === file.sha256)),
                ),
            );
            if (named) continue;
            const dest = yield* Effect.orDie(fileDest(input.dir, file.path));
            yield* Effect.orDie(fs.remove(partPath(dest), { force: true }));
          }
        });

        /**
         * Deletes what an item wrote: the `.part` files, the files it put in place itself (`placedFiles`: not one it
         * found in place, which another download placed, even one cleared from the list since), then the folders left
         * empty. A file another item of the list names too (queued, running, done or failed; not a canceled one, whose
         * files are gone) is left as it is, its `.part` included: two variants of a repository share their projector,
         * and the copy the first one placed, or the `.part` the next one resumes, is not this item's to delete.
         *
         * An update deletes its `.part` files only: what it put in place is the model. A done item that names them is
         * the download it replaces, which resumes nothing.
         */
        const discard = Effect.fnUntraced(function* (item: DownloadItem) {
          const all = yield* repo.list;
          const others = Arr.filter(all, (other) => other.id !== item.id && other.status !== 'canceled');
          const shared = new Set<string>();
          for (const other of others) {
            if (item.replaces && other.status === 'done') continue;
            for (const file of other.files) {
              const dest = yield* Effect.option(fileDest(other.dir, file.path));
              if (Option.isSome(dest)) shared.add(dest.value);
            }
          }
          const placedByItem = yield* repo.placedFiles(item.id);
          const placed = new Set(placedByItem);
          const dests: Array<string> = [];
          for (const file of item.files) {
            const dest = yield* fileDest(item.dir, file.path);
            dests.push(dest);
            if (shared.has(dest)) continue;
            yield* fs.remove(partPath(dest), { force: true });
            if (placed.has(file.path) && !item.replaces) yield* fs.remove(dest, { force: true });
          }
          // Up to the models folder, `<models>/<org>/<name>` being the item's.
          yield* removeEmptyFolders(path.dirname(path.dirname(item.dir)), dests).pipe(
            Effect.provideService(Path.Path, path),
          );
        });

        /**
         * Under the lock, from the transfer of item `id`: the progress is published at once when the phase or the file
         * changes, else measured at most every `liveEvery` per item (the bytes per second smoothed) and published at
         * most every `liveEvery` for the whole queue: a measure that comes sooner waits in the state for the next
         * message, so several downloads do not send several times as many messages. When the transfer goes to another
         * file, the item is published first, the files before it done: a client tells the parts apart by these flags.
         */
        const report =
          (id: number) =>
          (progress: TransferProgress): Effect.Effect<void> =>
            SynchronizedRef.updateEffect(state, (s) =>
              Effect.gen(function* () {
                const run = s.running.get(id);
                if (run === undefined || (yield* Ref.get(closing))) return s;
                const now = yield* Clock.currentTimeMillis;
                // A chunk's progress; an attempt or an answer that starts, `verifying` and `retrying` go out at once.
                const steady = progress.throttled;
                const elapsed = now - run.lastEmit;
                if (steady && elapsed < liveEveryMs) return s;
                const instant = steady && elapsed > 0 ? ((progress.bytesDone - run.lastBytes) * 1000) / elapsed : 0;
                const bps = !steady
                  ? progress.phase === 'downloading'
                    ? run.live.bps
                    : 0
                  : run.live.bps > 0
                    ? 0.7 * run.live.bps + 0.3 * instant
                    : instant;
                const live: DownloadLive = {
                  ...run.live,
                  phase: progress.phase,
                  file: progress.file,
                  bytesDone: progress.bytesDone,
                  retryAt: progress.retryAt,
                  bps,
                };
                if (progress.file !== run.live.file) {
                  yield* repo
                    .get(id)
                    .pipe(Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: published })));
                }
                const updated = new Map(s.running);
                updated.set(id, { ...run, live, lastEmit: now, lastBytes: progress.bytesDone });
                if (steady && now - s.lastPublish < liveEveryMs) {
                  yield* Metric.update(DownloadMetrics.bps, totalBps(updated));
                  return { ...s, running: updated };
                }
                return yield* publishLive(updated);
              }),
            );

        /** Runs the transfer until it ends or the item is canceled; a cancel waits for the transfer to stop. */
        const process = Effect.fnUntraced(function* (item: DownloadItem, canceled: Deferred.Deferred<void>) {
          const fiber = yield* Effect.forkChild(transfer(item, report(item.id)).pipe(Effect.provideContext(context)));
          const outcome = yield* Fiber.await(fiber).pipe(
            Effect.map(outcomeOf),
            Effect.raceFirst(Deferred.await(canceled).pipe(Effect.as({ _tag: 'canceled' } as const))),
            Effect.onInterrupt(() => Fiber.interrupt(fiber)),
          );
          if (outcome._tag === 'canceled') yield* Fiber.interrupt(fiber);
          return outcome;
        });

        /** A transfer that gave up: logged (a defect with its cause), the item saved `error`. */
        const failed = Effect.fnUntraced(function* (
          item: DownloadItem,
          outcome: Extract<Outcome, { readonly _tag: 'error' }>,
        ) {
          const line = `[llama-webui] download ${item.repo}/${item.key} failed: ${outcome.message}`;
          yield* Option.match(outcome.defect, {
            onNone: () => Effect.logError(line),
            onSome: (cause) => Effect.logError(line, cause),
          });
          return yield* repo.setStatus(item.id, 'error', { error: outcome.message, code: outcome.code });
        });

        /** Under the lock: the item saved and published with how it ended, removed from the running set. */
        const finish = (id: number, canceled: Deferred.Deferred<void>, outcome: Outcome) =>
          SynchronizedRef.updateEffect(state, (s) =>
            Effect.gen(function* () {
              // Stopping: the item stays `downloading`, resumed by the next start.
              if (yield* Ref.get(closing)) return s;
              const found = yield* repo.get(id);
              if (Option.isNone(found)) return yield* Effect.die(`download ${id} left the table while it ran`);
              const item = found.value;
              // Canceled, even when the transfer ended first: the cancel came before this look.
              const wasCanceled = yield* Deferred.isDone(canceled);
              const status = wasCanceled ? 'canceled' : outcome._tag;
              yield* DownloadMetrics.items.pipe(Metric.withAttributes({ status }), Metric.update(1));
              if (!wasCanceled && outcome._tag === 'error') yield* Metric.update(DownloadMetrics.errors, outcome.code);
              const saved = yield* wasCanceled
                ? discard(item).pipe(
                    // Canceled all the same; what is left on disk is named in the log.
                    Effect.catch((error) =>
                      Effect.logWarning(
                        `[llama-webui] download ${item.repo}/${item.key} canceled, ` +
                          `but what it wrote in ${item.dir} could not all be deleted:`,
                        error,
                      ),
                    ),
                    Effect.andThen(repo.setStatus(id, 'canceled')),
                  )
                : outcome._tag === 'error'
                  ? failed(item, outcome)
                  : repo.setStatus(id, 'done');
              const remainingRunning = new Map(s.running);
              remainingRunning.delete(id);
              yield* published(saved);
              return yield* publishLive(remainingRunning);
            }),
          );

        /**
         * A failure that gets out of a worker (the database failing…) frees its slot without disturbing the other
         * workers, and is logged. An item it left running is saved `canceled` when a cancel came (what it wrote deleted
         * as far as possible), else `error` (`download-failed`), so that no worker takes it again (a failure that
         * repeats would loop), and the freed slot is filled: Retry puts it back. When that write fails too, the item
         * stays `downloading`, taken first by the next look at the queue. A failure after the item's end (the `fill`
         * that follows it) leaves the item as it was saved. Nothing here fails: the slot is always freed.
         */
        const stopped = (id: number, cause: Cause.Cause<unknown>) =>
          SynchronizedRef.updateEffect(state, (s) =>
            Effect.gen(function* () {
              const run = s.running.get(id);
              if (run === undefined) return (yield* Ref.get(dirty)) ? yield* fill(s) : s;
              const running = new Map(s.running);
              running.delete(id);
              // Stopping: the item stays `downloading`, nothing is sent.
              if (yield* Ref.get(closing)) return { ...s, running };
              const item = run.item;
              const save = (yield* Deferred.isDone(run.canceled))
                ? discard(item).pipe(
                    Effect.catchCause((deleting) =>
                      Effect.logWarning(
                        `[llama-webui] download ${item.repo}/${item.key} canceled, ` +
                          `but what it wrote in ${item.dir} could not all be deleted:`,
                        deleting,
                      ),
                    ),
                    Effect.andThen(repo.setStatus(id, 'canceled')),
                  )
                : repo.setStatus(id, 'error', { error: UNEXPECTED_STOP, code: 'download-failed' });
              const saved = yield* save.pipe(
                Effect.flatMap(published),
                Effect.as(true),
                Effect.catchCause((saving) =>
                  Effect.logWarning(
                    `[llama-webui] download ${id} stays downloading: its status could not be saved:`,
                    saving,
                  ).pipe(Effect.as(false)),
                ),
              );
              const next = yield* publishLive(running);
              return saved || (yield* Ref.get(dirty)) ? yield* fill(next) : next;
            }),
          ).pipe(
            // Logged after the save (a test sees the row as the queue left it), whatever the step above did.
            Effect.ensuring(Effect.logError('[llama-webui] download queue stopped:', cause)),
          );

        /** One worker fiber: transfers `item`, saves its outcome, then fills any newly freed slot. */
        const runItem = (item: DownloadItem, canceled: Deferred.Deferred<void>): Effect.Effect<void> =>
          Effect.gen(function* () {
            const outcome = yield* process(item, canceled).pipe(Effect.trackDuration(DownloadMetrics.duration));
            yield* finish(item.id, canceled, outcome);
            if (!(yield* Ref.get(closing))) yield* SynchronizedRef.updateEffect(state, fill);
          }).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) ? stopped(item.id, exit.cause) : Effect.void,
            ),
            Effect.withSpan('Downloads.worker', { root: true, attributes: { id: item.id } }),
          );

        /**
         * Under the lock: starts pending items up to `maxConcurrentDownloads`, skipping any whose remaining files
         * overlap with an already-running item's destination paths (single writer per `.part`). An item left
         * `downloading` that does not start now (a lower limit since the last run, a status a failed worker could not
         * save) is saved `queued` again, so that no row says it downloads while nothing does. It never fails: the
         * writes come first, and a failure among them (the database failing…) is logged, marks the queue due for
         * another look (`dirty`) and stops the pass; the items already saved `downloading` are then forked and
         * recorded all the same, in a step that cannot fail, so that a worker never runs outside the state and a row
         * saved `downloading` always has one.
         */
        const fill = (s: State): Effect.Effect<State> =>
          Effect.gen(function* () {
            if (yield* Ref.get(closing)) return s;
            yield* Ref.set(dirty, false);
            const starts: Array<{ readonly item: DownloadItem; readonly dests: ReadonlySet<string> }> = [];
            yield* Effect.gen(function* () {
              const { maxConcurrentDownloads: limit } = yield* settings.get;
              const candidates = yield* repo.pending;
              const activeDests = new Set<string>();
              for (const run of s.running.values()) {
                for (const dest of run.dests) activeDests.add(dest);
              }
              for (const candidate of candidates) {
                if (s.running.has(candidate.id)) continue;
                if (s.running.size + starts.length < limit) {
                  const dests = yield* destsOf(candidate);
                  if (!overlaps(dests, activeDests)) {
                    const item =
                      candidate.status === 'downloading'
                        ? candidate
                        : yield* repo.setStatus(candidate.id, 'downloading');
                    yield* published(item);
                    starts.push({ item, dests });
                    for (const dest of dests) activeDests.add(dest);
                    continue;
                  }
                }
                if (candidate.status === 'downloading') {
                  yield* repo.setStatus(candidate.id, 'queued').pipe(Effect.flatMap(published));
                }
              }
            }).pipe(
              Effect.catchCauseIf(Predicate.not(Cause.hasInterruptsOnly), (cause) =>
                Ref.set(dirty, true).pipe(
                  Effect.andThen(
                    Effect.logError('[llama-webui] download queue could not start what is pending:', cause),
                  ),
                ),
              ),
            );
            if (starts.length === 0) return s;
            const now = yield* Clock.currentTimeMillis;
            const running = new Map(s.running);
            for (const { item, dests } of starts) {
              const done = doneBytes(item.files);
              const live: DownloadLive = {
                id: item.id,
                phase: 'downloading',
                file: Arr.findFirst(item.files, (file) => !file.done).pipe(
                  Option.map((file) => file.path),
                  Option.getOrElse(() => ''),
                ),
                bytesDone: done,
                totalBytes: item.totalBytes,
                bps: 0,
                retryAt: null,
              };
              const canceled = yield* Deferred.make<void>();
              const fiber = yield* Effect.forkIn(runItem(item, canceled), scope);
              running.set(item.id, { id: item.id, item, dests, fiber, canceled, live, lastEmit: now, lastBytes: done });
            }
            return yield* publishLive(running);
          });

        /** Under the lock: marks the queue due for a look and fills any free slots. */
        const kicked = (s: State): Effect.Effect<State> => Ref.set(dirty, true).pipe(Effect.andThen(fill(s)));

        const list = SynchronizedRef.modifyEffect(state, (s) =>
          Effect.map(repo.list, (items) => [{ items, live: liveOf(s.running) }, s] as const),
        ).pipe(Effect.withSpan('Downloads.list'));

        const enqueue = Effect.fn('Downloads.enqueue')(function* (inputs: ReadonlyArray<NewDownload>) {
          return yield* serial(
            Effect.gen(function* () {
              // Named twice in one call: the second is already in the queue the first makes.
              const seen = new Set<string>();
              for (const input of inputs) {
                const key = `${input.repo}\n${input.key}`;
                if (seen.has(key)) return yield* alreadyQueued(input.name);
                seen.add(key);
                yield* refuseQueued(input);
              }
              const todo: Array<NewDownload> = [];
              let need = 0;
              for (const input of inputs) {
                if (input.replaces === true) yield* dropStaleParts(input);
                const left = yield* remaining(input.dir, input.files, input.replaces === true);
                need += left.bytes;
                if (Arr.isReadonlyArrayNonEmpty(left.files)) todo.push({ ...input, files: left.files });
              }
              const [first] = todo;
              if (first === undefined) return [];
              yield* checkSpace(first.dir, need);
              // The rows (one transaction), their messages and starting available slots in one step: a cancel or a list
              // sees all or none.
              return yield* SynchronizedRef.modifyEffect(state, (s) =>
                Effect.gen(function* () {
                  const items = yield* repo.createAll(todo);
                  yield* Effect.forEach(items, published, { discard: true });
                  return [items, yield* kicked(s)] as const;
                }),
              ).pipe(Effect.uninterruptible);
            }),
          );
        });

        const retry = Effect.fn('Downloads.retry')(function* (id: number) {
          return yield* serial(
            Effect.gen(function* () {
              const found = yield* repo.get(id);
              if (Option.isNone(found)) return yield* DownloadNotFound.make({ message: 'Download not found' });
              const item = found.value;
              if (item.status !== 'error' && item.status !== 'canceled') {
                return yield* NotFinished.make({ message: 'Only a failed or canceled download can be retried' });
              }
              yield* refuseQueued(item);
              const left = yield* remaining(item.dir, item.files, item.replaces);
              yield* checkSpace(item.dir, left.bytes);
              return yield* SynchronizedRef.modifyEffect(state, (s) =>
                Effect.gen(function* () {
                  const queued = yield* repo.requeue(id);
                  yield* published(queued);
                  return [queued, yield* kicked(s)] as const;
                }),
              ).pipe(Effect.uninterruptible);
            }),
          );
        });

        const remove = Effect.fn('Downloads.remove')(function* (id: number) {
          yield* SynchronizedRef.modifyEffect(state, (s) =>
            Effect.gen(function* () {
              const found = yield* repo.get(id);
              if (Option.isNone(found)) return yield* DownloadNotFound.make({ message: 'Download not found' });
              const item = found.value;
              const run = s.running.get(id);
              if (run !== undefined) {
                // The worker stops the transfer, then deletes, saves, publishes and starts the next item.
                yield* Deferred.succeed(run.canceled, undefined);
              } else if (isDownloadActive(item.status)) {
                // Out of the queue first: `fill` must not take it while its files are deleted.
                const canceled = yield* repo.setStatus(id, 'canceled');
                yield* published(canceled);
                yield* Effect.orDie(discard(item));
              } else {
                yield* repo.remove(id);
                yield* hub.publish({ type: 'download-deleted', payload: { ids: [id] } });
              }
              return [undefined, s] as const;
            }),
          ).pipe(Effect.uninterruptible);
        });

        const clear = SynchronizedRef.modifyEffect(state, (s) =>
          Effect.gen(function* () {
            const ids = yield* repo.clearFinished;
            if (Arr.isReadonlyArrayNonEmpty(ids)) yield* hub.publish({ type: 'download-deleted', payload: { ids } });
            return [ids.length, s] as const;
          }),
        ).pipe(Effect.uninterruptible, Effect.withSpan('Downloads.clear'));

        const configure = SynchronizedRef.updateEffect(state, kicked).pipe(
          Effect.uninterruptible,
          Effect.withSpan('Downloads.configure'),
        );

        // Every active transfer stops, nothing is written after it: the items stay `downloading`, their `.part` kept.
        // The fibers are read under the lock and stopped outside it, their last steps taking the lock.
        yield* shutdown.before(
          Effect.gen(function* () {
            const fibers = yield* SynchronizedRef.modifyEffect(state, (s) =>
              Ref.set(closing, true).pipe(
                Effect.as([Arr.map(Arr.fromIterable(s.running.values()), (run) => run.fiber), s] as const),
              ),
            );
            if (Arr.isReadonlyArrayNonEmpty(fibers)) yield* Fiber.interruptAll(fibers);
          }).pipe(Effect.withSpan('Downloads.shutdown')),
        );

        // The items left queued or downloading by the last run.
        yield* SynchronizedRef.updateEffect(state, kicked);

        return Downloads.of({ list, enqueue, retry, remove, clear, configure });
      }),
    );

  /** The queue on the disk's free space, a 1 GiB margin; attempts after 2, 4, 8, 16 and 30 s, restarted after 60 s without data. */
  static readonly layer = Downloads.layerWith({ retryDelays: RETRY_DELAYS, stall: STALL, liveEvery: '250 millis' });
}
