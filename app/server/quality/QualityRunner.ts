import {
  type BenchRunning,
  type DatasetInvalid,
  type ExternalServerRunning,
  type LlamaBuildRunning,
  QualityConfigChanged,
  type QualityItem,
  type QualityLive,
  QualityNothingToResume,
  type QualityRun,
  type QualityRunning,
  type QualityRunRequest,
  QualityRunNotFound,
  QualityRunNotRunning,
  type QualityRunStatus,
  QualityRunStillRunning,
  type QualityServer,
  runInterval,
  type ScoredItem,
  maxTokensOf,
  pausedAfter,
  QUALITY_CATALOGUE,
  scoredOf,
  ServerNotReady,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Metric,
  Option,
  type Path,
  Result,
  Schema,
  Stream,
  SynchronizedRef,
} from 'effect';
import { failureMessage } from '../chat/request.ts';
import { type ChatTarget, chatTarget } from '../chat/target.ts';
import type { HubError } from '../hf/HfClient.ts';
import { type ChatStreamFailure, streamChat } from '../llama/chatStream.ts';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { baseUrlOf } from '../llama/probes.ts';
import type { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { QualityMetrics } from '../runtime/Metrics.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { WsHub } from '../ws/WsHub.ts';
import { gradeMcq, mcqPrompt, PROMPT_VERSION } from './graders/mcq.ts';
import {
  HEAD,
  keepEnds,
  TAIL,
  etaOf,
  itemKey,
  itemPlan,
  type PlannedItem,
  requestBody,
  slotContextOf,
  totalSlotsOf,
} from './plan.ts';
import { type Dataset, QualityDatasets } from './QualityDatasets.ts';
import { QualityRunsRepo } from './QualityRunsRepo.ts';
import { refuseExternal, sameConfig, snapshotAt } from './serverSnapshot.ts';

/** Why a run ended other than `done`, as it is saved. */
interface RunError {
  readonly tag: string;
  readonly message: string;
}

/** llama-webui stopped during the run (the same error as a run found left running at the next start). */
const INTERRUPTED: RunError = { tag: 'Interrupted', message: 'interrupted (llama-webui stopped)' };
/** The server stopped answering: a reply cut, a request refused, or no server any more. */
const SERVER_GONE: RunError = { tag: 'LlamaUnreachable', message: 'llama-server stopped during the run' };
/** The server now runs another profile or model than the one the run measures. */
const CONFIG_CHANGED: RunError = {
  tag: 'QualityConfigChanged',
  message: 'llama-server now runs another model or profile',
};
/** Why a stopped run cannot be resumed though its server is the same: its questions or its prompts changed. */
const CONTENT_CHANGED = 'The prompts or the dataset of this benchmark changed since this run: start a new run';
/** The content of an item whose reply did not come within the item's deadline. */
const TIMED_OUT = 'timed out';

/** An item stopped the whole run: the run is saved `interrupted` with `error`. */
class Halt extends Schema.TaggedError<Halt, { readonly Halt: unique symbol }>()('QualityHalt', {
  tag: Schema.String,
  message: Schema.String,
}) {}

const halt = (error: RunError) => Halt.make({ tag: error.tag, message: error.message });
const notReady = () => ServerNotReady.make({ message: 'llama-server is not ready' });
const notFound = () => QualityRunNotFound.make({ message: 'Quality run not found' });

/**
 * What the run of the moment has done, under its own lock: once `final`, its result is saved and it writes nothing.
 * `live.done` is the run's `counts.done` (the items with a stored result, errors included): an `error` item asked again
 * replaces its row and is not counted twice.
 */
interface Progress {
  readonly final: boolean;
  readonly live: QualityLive;
  /** When the items of this start began (the ETA's clock). */
  readonly since: number;
  /** The items this start asks (its plan). */
  readonly planned: number;
  /** Items finished since `since`. */
  readonly finished: number;
  /** The keys (`itemKey`) of the `error` items stored before this start and asked again by it. */
  readonly retried: ReadonlySet<string>;
  /**
   * The outcome of every item stored, by `itemKey`: the live's score is computed from it when it is published. Held
   * without the replies, and changed in place by `record` (under the progress lock): a copy per item would cost the
   * size of the run each time.
   */
  readonly outcomes: Map<string, ScoredItem>;
  /** The run's samples per question (its interval: Wilson for one, a t interval for more). */
  readonly samples: number;
  /** When the live was last published. */
  readonly publishedAt: number;
  /** A live not published yet (dropped by the throttle): the flush of the run sends it. */
  readonly pending: boolean;
}

/** The live of `p` with its score and interval computed from the outcomes stored so far. */
const scoredLive = (p: Progress): QualityLive => {
  const interval = runInterval(Array.from(p.outcomes.values()), p.samples);
  return { ...p.live, score: interval?.score ?? null, low: interval?.low ?? null, high: interval?.high ?? null };
};

/** The counts of a live: each outcome of `outcomes`, as the run's `counts` count them (errors apart). */
const liveCounts = (
  outcomes: Iterable<ScoredItem>,
): Pick<QualityLive, 'correct' | 'unparsed' | 'truncated' | 'error'> => {
  const counts = { correct: 0, unparsed: 0, truncated: 0, error: 0 };
  for (const { status } of outcomes) if (status !== 'wrong') counts[status] += 1;
  return counts;
};

/** The run of the moment. */
interface Active {
  readonly runId: number;
  readonly progress: SynchronizedRef.SynchronizedRef<Progress>;
}

interface Current {
  readonly active: Active;
  readonly fiber: Fiber.Fiber<void>;
}

interface State {
  readonly current: Option.Option<Current>;
  /** llama-webui is stopping: no run starts any more. */
  readonly closing: boolean;
}

/** What a run asks of: the server it started on, and the context of a slot (`max_tokens`' cap). */
interface Job {
  readonly run: QualityRun;
  readonly origin: ChatTarget;
  /** The command line the server ran at the start (`Supervisor.lastCommand`), null when it is not known. */
  readonly command: string | null;
  readonly slotContext: number | null;
  /** The dataset a resume already read to check its version. */
  readonly dataset: Option.Option<Dataset>;
  /** A resume: a dataset that cannot be read leaves the run `interrupted` (resumable), not `failed`. */
  readonly resumed: boolean;
}

/** A reply gathered: its content (never its reasoning), how it ended and its generated tokens. */
interface Answer {
  readonly content: string;
  readonly finishReason: string | null;
  readonly tokens: number | null;
}

/**
 * The quality benchmarks: one run at a time, on the managed llama-server already running, its questions
 * asked in parallel up to the server's slots, each reply graded and stored as it ends. The run holds `ServerLock`
 * (no speed benchmark meanwhile) from its start to its end; it runs in a fiber of the layer's scope and publishes
 * `quality-run` and `quality-progress`.
 */
export class QualityRunner extends Context.Service<
  QualityRunner,
  {
    /** A new run: the lock taken, the server recorded, the run saved `preparing` and started in the background. */
    readonly start: (
      request: QualityRunRequest,
    ) => Effect.Effect<
      QualityRun,
      QualityRunning | BenchRunning | LlamaBuildRunning | ServerNotReady | ExternalServerRunning
    >;
    /**
     * Runs the missing and `error` items of an `interrupted` or `cancelled` run, or the `error` items of a `done` one, on
     * the same configuration (the same server, prompts and dataset). A dataset that cannot be read at the request refuses
     * it with its error, the run left as it was.
     */
    readonly resume: (
      id: number,
    ) => Effect.Effect<
      QualityRun,
      | QualityRunning
      | BenchRunning
      | LlamaBuildRunning
      | ServerNotReady
      | ExternalServerRunning
      | QualityRunNotFound
      | QualityRunStillRunning
      | QualityNothingToResume
      | QualityConfigChanged
      | HubError
      | DatasetInvalid
    >;
    /**
     * Deletes a run that is not running, with its items, and publishes `quality-deleted`: under the state's lock, so a
     * start or a resume of it in flight is either refused after it or seen by it.
     */
    readonly remove: (id: number) => Effect.Effect<void, QualityRunNotFound | QualityRunStillRunning>;
    /** Saves the current run `cancelled` if it has this id, then stops it and waits for its end. */
    readonly cancel: (id: number) => Effect.Effect<void, QualityRunNotFound | QualityRunNotRunning>;
    readonly live: Effect.Effect<QualityLive | null>;
    /** The id of the run in progress. */
    readonly current: Effect.Effect<number | null>;
  }
>()('@llama-webui/app/server/quality/QualityRunner') {
  /**
   * The runner. `itemTimeout`: how long one reply may take (past it, the item is `error`, `timed out`, retried by a
   * resume); `liveThrottle`: the most frequent `quality-progress` of finished items; `target`: the server asked
   * (`chatTarget` by default). At its build, the runs left `preparing` or `running` become `interrupted`. Its shutdown
   * step saves the run in progress `interrupted`, then stops it: it belongs above the supervisor, so it runs while
   * llama-server still answers and before the supervisor stops it.
   */
  static readonly layerWith = (options: {
    readonly itemTimeout: Duration.Input;
    readonly liveThrottle: Duration.Input;
    readonly target?: Effect.Effect<Option.Option<ChatTarget>>;
  }): Layer.Layer<
    QualityRunner,
    never,
    | QualityRunsRepo
    | QualityDatasets
    | ServerLock
    | WsHub
    | Shutdown
    | LlamaHttp
    | Supervisor
    | ProfilesRepo
    | Path.Path
  > =>
    Layer.effect(
      QualityRunner,
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const datasets = yield* QualityDatasets;
        const lock = yield* ServerLock;
        const hub = yield* WsHub;
        const shutdown = yield* Shutdown;
        const http = yield* LlamaHttp;
        const supervisor = yield* Supervisor;
        const scope = yield* Effect.scope;
        const context = yield* Effect.context<Supervisor | ProfilesRepo | Path.Path | LlamaHttp>();
        const target = options.target ?? chatTarget.pipe(Effect.provideContext(context));
        const itemTimeout = Duration.fromInputUnsafe(options.itemTimeout);
        const throttleMs = Duration.toMillis(Duration.fromInputUnsafe(options.liveThrottle));

        // The last run's orphans, before any request is served.
        yield* repo.stopOrphans;

        const state = yield* SynchronizedRef.make<State>({ current: Option.none(), closing: false });

        const publishRun = (run: QualityRun) => hub.publish({ type: 'quality-run', payload: run });
        const publishLive = (live: QualityLive | null) => hub.publish({ type: 'quality-progress', payload: live });

        /** The server that answers and its record, or why there is none to measure: an external one is not measured. */
        const locate = Effect.gen(function* () {
          yield* refuseExternal.pipe(Effect.provideContext(context));
          const to = yield* target;
          if (Option.isNone(to)) return yield* notReady();
          const server = yield* snapshotAt(to.value).pipe(Effect.provideContext(context));
          return { origin: to.value, server };
        });

        /**
         * Saves the end of the run, unless it is saved already (by a cancel, the shutdown step or an item that
         * stopped it): whether this call saved it.
         */
        const finish = (active: Active, status: QualityRunStatus, error: RunError | null) =>
          SynchronizedRef.modifyEffect(active.progress, (p) =>
            p.final
              ? Effect.succeed([false, p] as const)
              : Effect.gen(function* () {
                  const finishedAt = yield* Clock.currentTimeMillis;
                  const saved = yield* repo.setStatus(active.runId, status, { error, finishedAt });
                  yield* QualityMetrics.runs.pipe(Metric.withAttributes({ status }), Metric.update(1));
                  yield* publishRun(saved);
                  return [true, { ...p, final: true }] as const;
                }),
          ).pipe(Effect.uninterruptible);

        /** The run goes `running` once its dataset is read, its live counted from the items it keeps. */
        const begin = (
          active: Active,
          fields: {
            /** None keeps the stored one (a resume). */
            readonly datasetVersion: Option.Option<string>;
            readonly totalItems: number;
            readonly startedAt: number | null;
            /** The items stored already (errors included), the run's `counts.done`. */
            readonly done: number;
            /** Those items' outcomes: the live counts them and scores them. */
            readonly stored: ReadonlyArray<ScoredItem & { readonly sample: number }>;
            readonly planned: number;
            readonly retried: ReadonlySet<string>;
          },
        ) =>
          SynchronizedRef.modifyEffect(active.progress, (p) =>
            p.final
              ? Effect.succeed([false, p] as const)
              : Effect.gen(function* () {
                  const now = yield* Clock.currentTimeMillis;
                  const saved = yield* repo.setStatus(active.runId, 'running', {
                    ...Option.match(fields.datasetVersion, {
                      onNone: () => ({}),
                      onSome: (datasetVersion) => ({ datasetVersion }),
                    }),
                    totalItems: fields.totalItems,
                    ...(fields.startedAt === null ? { startedAt: now } : {}),
                  });
                  yield* publishRun(saved);
                  const outcomes = new Map(Arr.map(fields.stored, (item) => [itemKey(item), scoredOf(item)] as const));
                  const next: Progress = {
                    ...p,
                    live: {
                      ...p.live,
                      done: fields.done,
                      total: fields.totalItems,
                      ...liveCounts(outcomes.values()),
                      etaMs: null,
                    },
                    outcomes,
                    since: now,
                    planned: fields.planned,
                    finished: 0,
                    retried: fields.retried,
                    publishedAt: now,
                    pending: false,
                  };
                  const live = scoredLive(next);
                  yield* publishLive(live);
                  return [true, { ...next, live }] as const;
                }),
          ).pipe(Effect.uninterruptible);

        /** Stores an item that ended and counts it, unless the run's result is saved already. */
        const record = (active: Active, item: QualityItem) =>
          SynchronizedRef.updateEffect(active.progress, (p) =>
            p.final
              ? Effect.succeed(p)
              : Effect.gen(function* () {
                  yield* repo.putItem(active.runId, item);
                  yield* QualityMetrics.items.pipe(Metric.withAttributes({ status: item.status }), Metric.update(1));
                  const now = yield* Clock.currentTimeMillis;
                  // An `error` item asked again replaces its row: it was counted when it was first stored.
                  const done = p.live.done + (p.retried.has(itemKey(item)) ? 0 : 1);
                  const finished = p.finished + 1;
                  const key = itemKey(item);
                  // The counts move by one: the item's outcome in, the one it replaces (an error retried) out.
                  const { correct, unparsed, truncated, error } = p.live;
                  const counts = { correct, unparsed, truncated, error };
                  const previous = p.outcomes.get(key)?.status;
                  if (previous !== undefined && previous !== 'wrong') counts[previous] -= 1;
                  if (item.status !== 'wrong') counts[item.status] += 1;
                  p.outcomes.set(key, scoredOf(item));
                  const next: Progress = {
                    ...p,
                    finished,
                    live: {
                      ...p.live,
                      ...counts,
                      done,
                      etaMs: etaOf({ elapsedMs: now - p.since, finished, remaining: p.planned - finished }),
                    },
                  };
                  // At most one live every `throttleMs`; one dropped is sent by the run's flush.
                  if (now - p.publishedAt < throttleMs) return { ...next, pending: true };
                  const live = scoredLive(next);
                  yield* publishLive(live);
                  return { ...next, live, publishedAt: now, pending: false };
                }),
          ).pipe(Effect.uninterruptible);

        /** Publishes the live the throttle dropped, unless the run's result is saved already. */
        const flush = (active: Active) =>
          SynchronizedRef.updateEffect(active.progress, (p) =>
            p.final || !p.pending
              ? Effect.succeed(p)
              : Effect.gen(function* () {
                  const now = yield* Clock.currentTimeMillis;
                  const live = scoredLive(p);
                  yield* publishLive(live);
                  return { ...p, live, publishedAt: now, pending: false };
                }),
          );

        /** One streamed request: its content gathered, its last `finish_reason` and its generated tokens. */
        const answerOf = (to: ChatTarget, body: unknown): Effect.Effect<Answer, ChatStreamFailure> =>
          streamChat(baseUrlOf(to), body).pipe(
            Stream.updateService(LlamaHttp, keyed(to.apiKey)),
            Stream.runFold(
              (): Answer => ({ content: '', finishReason: null, tokens: null }),
              (answer, chunk): Answer => {
                const choice = Option.getOrUndefined(Arr.head(chunk.choices ?? []));
                const content = choice?.delta?.content ?? '';
                return {
                  content: answer.content + content,
                  finishReason: choice?.finish_reason ?? answer.finishReason,
                  tokens: chunk.timings?.predicted_n ?? answer.tokens,
                };
              },
            ),
            Effect.provideService(LlamaHttp, http),
          );

        /**
         * Asks one item, grades and stores it. The server gone (none any more, a request refused, a reply cut) or
         * changed (another profile, or another command line launched) stops the run (`Halt`); a failed request or a
         * reply past the deadline is an `error` item. What is compared is what runs, not the stored profile: editing or
         * deleting the profile during the run changes nothing until llama-server is restarted with it.
         */
        const ask = Effect.fnUntraced(function* (active: Active, job: Job, item: PlannedItem) {
          const { run, origin } = job;
          const to = yield* target;
          if (Option.isNone(to)) return yield* halt(SERVER_GONE);
          const last = yield* supervisor.lastCommand;
          const command = Option.filter(last, (c) => c.profileId === to.value.profileId).pipe(
            Option.map((c) => c.display),
            Option.getOrNull,
          );
          if (to.value.profileId !== origin.profileId || command !== job.command) return yield* halt(CONFIG_CHANGED);
          const { prompt, letters, expected } = mcqPrompt(
            item.question,
            QUALITY_CATALOGUE[run.benchmark].shuffleChoices,
          );
          const body = requestBody({
            prompt,
            sample: item.sample,
            maxTokens: maxTokensOf({ benchmark: run.benchmark, sampling: run.sampling, slotContext: job.slotContext }),
            sampling: run.sampling,
          });
          const started = yield* Clock.currentTimeMillis;
          const answer = yield* answerOf(to.value, body).pipe(Effect.timeoutOption(itemTimeout), Effect.result);
          const durationMs = (yield* Clock.currentTimeMillis) - started;
          const base = { questionId: item.question.id, sample: item.sample, expected, durationMs };
          if (Result.isFailure(answer)) {
            const failure = answer.failure;
            if (failure._tag === 'LlamaUnreachable' || failure._tag === 'LlamaStreamCut') {
              return yield* halt(SERVER_GONE);
            }
            // An error body can be of any length: stored within the same limit as a reply.
            const content = failure.pipe(failureMessage, keepEnds({ head: HEAD, tail: TAIL }));
            return yield* record(active, { ...base, status: 'error', extracted: null, tokens: null, content });
          }
          if (Option.isNone(answer.success)) {
            return yield* record(active, {
              ...base,
              status: 'error',
              extracted: null,
              tokens: null,
              content: TIMED_OUT,
            });
          }
          const reply = answer.success.value;
          // Graded on the whole reply: its `Answer: X` is at its end, past what is stored.
          const grade = gradeMcq(reply, letters, expected);
          yield* record(active, {
            ...base,
            status: grade.status,
            extracted: grade.extracted,
            tokens: reply.tokens,
            content: keepEnds(reply.content, { head: HEAD, tail: TAIL }),
          });
        });

        /** The work of a run: its dataset read, its items asked (those kept skipped), its end saved. */
        const work = (active: Active, job: Job) =>
          Effect.gen(function* () {
            const { run } = job;
            // A resume of a run whose version is recorded hands the dataset it read (and checked) at the request; a new
            // run, or a resume of one stopped before its dataset was read (`datasetVersion` empty), reads it here.
            const loaded = yield* Option.match(job.dataset, {
              onNone: () => datasets.load(run.benchmark),
              onSome: Effect.succeed,
            }).pipe(Effect.result);
            if (Result.isFailure(loaded)) {
              const error = { tag: loaded.failure._tag, message: loaded.failure.message };
              // A resumed run, or one with items, stays resumable: only a new run with nothing done is `failed`.
              const resumable = job.resumed || run.counts.done > 0;
              yield* finish(active, resumable ? 'interrupted' : 'failed', error);
              return;
            }
            const dataset = loaded.success;
            const questions = Arr.take(dataset.questions, run.size);
            const planned = new Set(Arr.map(questions, (q) => q.id));
            // The outcomes only: the plan never reads the replies.
            const scored = yield* repo.scoredItems(run.id);
            const stored = Arr.filter(scored, (i) => planned.has(i.questionId));
            const kept = Arr.filter(stored, (i) => i.status !== 'error');
            const plan = itemPlan({
              questions,
              samples: run.samples,
              kept: new Set(Arr.map(kept, (i) => itemKey(i))),
            });
            const totalItems = questions.length * run.samples;
            const began = yield* begin(active, {
              // A resume keeps the version its items were asked at (checked equal to the one read).
              datasetVersion: run.datasetVersion === '' ? Option.some(dataset.version) : Option.none(),
              totalItems,
              startedAt: run.startedAt,
              done: stored.length,
              stored,
              planned: plan.length,
              retried: new Set(Arr.flatMap(stored, (i) => (i.status === 'error' ? [itemKey(i)] : []))),
            });
            if (!began) return;
            yield* Effect.scoped(
              Effect.gen(function* () {
                // The trailing edge of the throttle: a live it dropped is sent within `throttleMs`, so a slow item
                // after a burst does not leave the progress behind.
                if (throttleMs > 0) {
                  yield* flush(active).pipe(Effect.delay(options.liveThrottle), Effect.forever, Effect.forkScoped);
                }
                yield* Effect.forEach(plan, (item) => ask(active, job, item), {
                  concurrency: run.concurrency,
                  discard: true,
                });
              }),
            );
            yield* finish(active, 'done', null);
          }).pipe(Effect.catchTag('QualityHalt', (stop) => finish(active, 'interrupted', stop).pipe(Effect.asVoid)));

        /**
         * The end of a run's fiber, however it ended: a defect is logged and the run saved `failed` (unless saved
         * already); then the run leaves the state, no live is published and the lock is given back. Each step on its
         * own: one that fails is logged and the next ones still run.
         */
        const end = (active: Active) => (exit: Exit.Exit<void>) =>
          Effect.gen(function* () {
            const step = <A>(effect: Effect.Effect<A>) =>
              effect.pipe(Effect.catchCause((failed) => Effect.logError('the end of a quality run failed', failed)));
            if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
              yield* Effect.logError('a quality run stopped on a defect', exit.cause);
              yield* Metric.update(QualityMetrics.crashed, 1);
              const defect = Cause.squash(exit.cause);
              const message = `internal error: ${defect instanceof Error ? defect.message : String(defect)}`;
              yield* step(finish(active, 'failed', { tag: 'InternalError', message }));
            }
            yield* SynchronizedRef.update(state, (s) => ({
              ...s,
              current: Option.filter(s.current, (c) => c.active !== active),
            }));
            yield* step(publishLive(null));
            yield* lock.releaseQuality;
          });

        /**
         * The last step of a start, under the state's lock and uninterrupted: refused while llama-webui stops, else
         * `prepare` saves the run `preparing`, it is published, and its work is forked in the layer's scope and
         * registered. A resume's `prepare` fails when a delete took its row first.
         */
        const launch = <E>(prepare: Effect.Effect<QualityRun, E>, job: Omit<Job, 'run'>) =>
          SynchronizedRef.modifyEffect(state, (s): Effect.Effect<readonly [QualityRun, State], ServerNotReady | E> =>
            s.closing
              ? Effect.fail(notReady())
              : Effect.gen(function* () {
                  const run = yield* prepare;
                  yield* publishRun(run);
                  const since = yield* Clock.currentTimeMillis;
                  const live: QualityLive = {
                    runId: run.id,
                    done: run.counts.done,
                    total: run.counts.total,
                    correct: run.counts.correct,
                    unparsed: run.counts.unparsed,
                    truncated: run.counts.truncated,
                    error: run.counts.error,
                    score: run.score,
                    low: run.low,
                    high: run.high,
                    etaMs: null,
                  };
                  const active: Active = {
                    runId: run.id,
                    progress: yield* SynchronizedRef.make<Progress>({
                      final: false,
                      live,
                      since,
                      planned: run.counts.total - run.counts.done + run.counts.error,
                      finished: 0,
                      retried: new Set(),
                      // Read again when the run begins (its items, once the dataset says which are planned).
                      outcomes: new Map(),
                      samples: run.samples,
                      publishedAt: since,
                      pending: false,
                    }),
                  };
                  yield* publishLive(live);
                  // The fiber starts uninterruptible and its `end` is attached before the work becomes interruptible:
                  // an interruption sent before its first step (a cancel right after the start) still runs `end`, which
                  // gives the lock back. A span of its own: the run outlives the request that started it.
                  const fiber = yield* work(active, { ...job, run }).pipe(
                    Effect.withSpan('QualityRunner.run', { root: true, attributes: { runId: run.id } }),
                    Effect.interruptible,
                    Effect.onExit(end(active)),
                    Effect.forkIn(scope, { uninterruptible: true }),
                  );
                  return [run, { ...s, current: Option.some({ active, fiber }) }] as const;
                }),
          ).pipe(Effect.uninterruptible);

        /**
         * The lock taken, then `prepare` given the server located and recorded: a refusal or a failure before the
         * fork gives the lock back; the location is interruptible, the rest is not.
         */
        const withLock = <E>(
          prepare: (located: {
            readonly origin: ChatTarget;
            readonly server: QualityServer;
          }) => Effect.Effect<QualityRun, E>,
        ) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* lock.takeForQuality;
              return yield* restore(locate).pipe(
                Effect.flatMap(prepare),
                Effect.onError(() => lock.releaseQuality),
              );
            }),
          );

        const start = Effect.fn('QualityRunner.start')(function* (request: QualityRunRequest) {
          return yield* withLock(({ origin, server }) => {
            const samples = request.samples ?? 1;
            // Never more requests at once than the server has slots: a request past them would wait in its queue, and
            // its time would count against the item's deadline.
            const slots = totalSlotsOf(server.props);
            const asked = request.concurrency ?? slots ?? 1;
            const create = repo.create({
              benchmark: request.benchmark,
              size: request.size,
              samples,
              concurrency: slots === null ? asked : Math.min(asked, slots),
              sampling: request.sampling ?? {},
              server,
              modelPath: server.modelPath,
              profileId: server.profileId,
              datasetVersion: '',
              promptVersion: PROMPT_VERSION,
              totalItems: request.size * samples,
            });
            return launch(create, {
              origin,
              command: server.command,
              slotContext: slotContextOf(server.props),
              dataset: Option.none(),
              resumed: false,
            });
          });
        });

        const currentId = SynchronizedRef.get(state).pipe(
          Effect.map((s) =>
            s.current.pipe(
              Option.map((c) => c.active.runId),
              Option.getOrNull,
            ),
          ),
        );

        /**
         * The run of `id` when it can be resumed: stopped (`interrupted` or `cancelled`) with an item left to run, or
         * `done` with `error` items, and asked with the prompts of now.
         */
        const resumable = Effect.fnUntraced(function* (id: number) {
          const found = yield* repo.get(id);
          if (Option.isNone(found)) return yield* notFound();
          const run = found.value;
          if (run.status === 'preparing' || run.status === 'running' || (yield* currentId) === id) {
            return yield* QualityRunStillRunning.make({
              message: 'This quality run is still running: cancel it first',
            });
          }
          const left = run.counts.total - (run.counts.done - run.counts.error);
          const stopped = run.status === 'interrupted' || run.status === 'cancelled';
          const retried = run.status === 'done' && run.counts.error > 0;
          if (!(stopped || retried) || left <= 0) {
            return yield* QualityNothingToResume.make({ message: 'Nothing to resume in this quality run' });
          }
          if (run.promptVersion !== PROMPT_VERSION)
            return yield* QualityConfigChanged.make({ message: CONTENT_CHANGED });
          return run;
        });

        const resume = Effect.fn('QualityRunner.resume')(function* (id: number) {
          // Checked before the lock (a refusal takes nothing), and again under it: the run may have been deleted or
          // resumed meanwhile.
          yield* resumable(id);
          return yield* withLock(
            Effect.fnUntraced(function* ({ origin, server }) {
              const run = yield* resumable(id);
              if (!sameConfig(run.server, server)) {
                return yield* QualityConfigChanged.make({
                  message: 'llama-server no longer runs the configuration of this quality run',
                });
              }
              // The dataset its items were asked from: read now (from its cache, as a rule) to compare its version, and
              // handed to the work. One that cannot be read refuses the resume with its error, the run left as it was;
              // a run stopped before its dataset was read (no version recorded) reads it in the work.
              const dataset =
                run.datasetVersion === ''
                  ? Option.none<Dataset>()
                  : yield* datasets.load(run.benchmark).pipe(Effect.asSome, Effect.interruptible);
              if (Option.exists(dataset, (d) => d.version !== run.datasetVersion)) {
                return yield* QualityConfigChanged.make({ message: CONTENT_CHANGED });
              }
              // Under the state's lock (`launch`): a delete that went first leaves no row to resume.
              const reset = repo.get(id).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.fail(notFound()),
                    onSome: (stopped) =>
                      Clock.currentTimeMillis.pipe(
                        Effect.flatMap((now) =>
                          repo.setStatus(id, 'preparing', {
                            error: null,
                            finishedAt: null,
                            pausedMs: pausedAfter(stopped, now),
                          }),
                        ),
                      ),
                  }),
                ),
              );
              return yield* launch(reset, {
                origin,
                command: server.command,
                slotContext: slotContextOf(run.server.props),
                dataset,
                resumed: true,
              });
            }),
          );
        });

        const remove = Effect.fn('QualityRunner.remove')(function* (id: number) {
          yield* SynchronizedRef.modifyEffect(state, (s) =>
            Effect.gen(function* () {
              const found = yield* repo.get(id);
              if (Option.isNone(found)) return yield* notFound();
              const { status } = found.value;
              if (
                status === 'preparing' ||
                status === 'running' ||
                Option.exists(s.current, (c) => c.active.runId === id)
              ) {
                return yield* QualityRunStillRunning.make({
                  message: 'This quality run is still running: cancel it first',
                });
              }
              const went = yield* repo.delete(id);
              if (!went) return yield* notFound();
              yield* hub.publish({ type: 'quality-deleted', payload: { id } });
              return [undefined, s] as const;
            }),
          ).pipe(Effect.uninterruptible);
        });

        const cancel = Effect.fn('QualityRunner.cancel')(function* (id: number) {
          // Read under the state's lock: a start in flight (its row stored, its fork not yet registered) is waited for,
          // so a run that answered `preparing` can be cancelled at once.
          const s = yield* SynchronizedRef.modify(state, (held) => [held, held] as const);
          const current = Option.filter(s.current, (c) => c.active.runId === id);
          if (Option.isNone(current)) {
            const found = yield* repo.get(id);
            if (Option.isNone(found)) return yield* notFound();
            return yield* QualityRunNotRunning.make({ message: 'This quality run is not running' });
          }
          // Saved first: the work, once stopped, finds its result saved and writes nothing after it. The save and the
          // interruption are sent in one uninterruptible step (a client that leaves in between would leave a run saved
          // `cancelled` still asking, and holding the lock); only the wait for its end is interruptible.
          const { saved, stopping } = yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const ours = yield* finish(current.value.active, 'cancelled', null);
              const interrupting = yield* current.value.fiber.pipe(Fiber.interrupt, Effect.forkIn(scope));
              return { saved: ours, stopping: interrupting };
            }),
          );
          yield* Fiber.join(stopping);
          if (!saved) return yield* QualityRunNotRunning.make({ message: 'This quality run is not running' });
        });

        // While the clients are still connected and llama-server still answers: the run in progress is saved
        // `interrupted` (its finished items kept, a resume continues it), then its work is stopped, which publishes no
        // live and gives the lock back. Read and closed in one step under the state's lock: a start that comes after
        // it is refused.
        yield* shutdown.before(
          Effect.gen(function* () {
            const s = yield* SynchronizedRef.modify(state, (held) => [held, { ...held, closing: true }] as const);
            if (Option.isNone(s.current)) return;
            yield* finish(s.current.value.active, 'interrupted', INTERRUPTED);
            yield* Fiber.interrupt(s.current.value.fiber).pipe(
              Effect.interruptible,
              Effect.timeout('2 seconds'),
              Effect.ignore,
            );
          }).pipe(Effect.withSpan('QualityRunner.shutdown')),
        );

        return QualityRunner.of({
          start,
          resume,
          remove,
          cancel,
          live: SynchronizedRef.get(state).pipe(
            Effect.flatMap((s) =>
              Option.match(s.current, {
                onNone: () => Effect.succeed(null),
                onSome: (c) => SynchronizedRef.get(c.active.progress).pipe(Effect.map(scoredLive)),
              }),
            ),
          ),
          current: currentId,
        });
      }),
    );

  /** The app's runner: 30 minutes per reply, a `quality-progress` every 500 ms at most, on `chatTarget`'s server. */
  static readonly layer = QualityRunner.layerWith({ itemTimeout: '30 minutes', liveThrottle: '500 millis' });
}
