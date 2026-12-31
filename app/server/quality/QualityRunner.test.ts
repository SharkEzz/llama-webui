import { assert, layer } from '@effect/vitest';
import {
  HfGated,
  HfUnreachable,
  type QualityRun,
  type QualityRunRequest,
  runInterval,
  wilson,
  type WsMessage,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Context,
  Deferred,
  type Duration,
  Effect,
  Layer,
  Number as Num,
  Option,
  Order,
  Ref,
  Result,
  Schedule,
  String as Str,
} from 'effect';
import type { ChatTarget } from '../chat/target.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import {
  FAKE,
  freePort,
  pidAlive,
  type QualityReply,
  type QualityStub,
  qualityStub,
  TLS_ARGS,
} from '../testing/llama.ts';
import { ServicesWithoutBench } from '../testing/services.ts';
import { WsHub } from '../ws/WsHub.ts';
import { PROMPT_VERSION } from './graders/mcq.ts';
import { type Dataset, type McqQuestion, QualityDatasets } from './QualityDatasets.ts';
import { QualityRunner } from './QualityRunner.ts';
import { type NewQualityRun, QualityRunsRepo } from './QualityRunsRepo.ts';

/** What the runner under test published, in order. */
class Published extends Context.Service<Published, Ref.Ref<ReadonlyArray<WsMessage>>>()(
  '@llama-webui/app/server/quality/QualityRunner.test/Published',
) {}

/** The services of the routes but the bench runner, and the recorder; each test builds the runner it tries. */
const Base = Layer.effect(Published, Ref.make<ReadonlyArray<WsMessage>>([])).pipe(
  Layer.provideMerge(ServicesWithoutBench),
);

/** A `WsHub` that records what is published, for the runner under test only. */
const RecordingHub = Layer.effect(
  WsHub,
  Effect.gen(function* () {
    const published = yield* Published;
    return WsHub.of({
      publish: (message) => Ref.update(published, Arr.append(message)),
      size: Effect.succeed(0),
      attach: () => Effect.void,
    });
  }),
);

/** Six invented questions; the right answers are A, B, A, C, A, D. */
const QUESTIONS: ReadonlyArray<McqQuestion> = Arr.map([0, 1, 0, 2, 0, 3], (answer, i) => ({
  id: `q${i + 1}`,
  question: `Invented question number ${i + 1}: which colour is the sky of planet Zorb${i + 1}?`,
  choices: ['teal', 'amber', 'violet', 'grey'],
  answer,
  category: 'invented',
}));

const DATASET: Dataset = { benchmark: 'mmlu-pro', version: 'test-v1', questions: QUESTIONS };

const PROPS = {
  model_path: '/m.gguf',
  build_info: 'b1-test',
  total_slots: 2,
  default_generation_settings: { n_ctx: 4096, params: { temperature: 0.8 } },
};

const REQUEST: QualityRunRequest = { benchmark: 'mmlu-pro', size: 4 };

/** A run of `REQUEST` as `start` stores it on the stub, its dataset read; without a profile, it cannot be resumed. */
const storedOn = (profileId: number | null = null): NewQualityRun => ({
  benchmark: 'mmlu-pro',
  size: 4,
  samples: 1,
  concurrency: 2,
  sampling: {},
  server: { profileId, profileName: null, command: null, modelPath: '/m.gguf', props: PROPS },
  modelPath: '/m.gguf',
  profileId,
  datasetVersion: 'test-v1',
  promptVersion: PROMPT_VERSION,
  totalItems: 4,
});

/** The runner under test, built in the test's scope, on the stub's server by default. */
const runnerWith = (options: {
  /** None: the server `chatTarget` finds (the supervisor's). */
  readonly target: Effect.Effect<Option.Option<ChatTarget>> | null;
  readonly datasets?: Layer.Layer<QualityDatasets>;
  readonly itemTimeout?: Duration.Input;
  readonly liveThrottle?: Duration.Input;
  /** How many items the runner's `putItem` writes before it dies on the next one. */
  readonly putItemDiesAfter?: number;
}) =>
  Layer.build(
    QualityRunner.layerWith({
      itemTimeout: options.itemTimeout ?? '10 seconds',
      liveThrottle: options.liveThrottle ?? '0 millis',
      ...(options.target === null ? {} : { target: options.target }),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          RecordingHub,
          options.datasets ?? QualityDatasets.layerFixed([DATASET]),
          dyingPutItem(options.putItemDiesAfter ?? Number.POSITIVE_INFINITY),
        ),
      ),
    ),
  ).pipe(Effect.map((context) => Context.get(context, QualityRunner)));

/** The pid of the managed llama-server once it is ready. */
const readyPid = Effect.flatMap(Supervisor, (supervisor) =>
  supervisor.state.pipe(
    Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: (s) => s.kind === 'ready' }),
    Effect.timeout('10 seconds'),
    Effect.orDie,
    Effect.map((s) => (s.kind === 'ready' ? s.pid : -1)),
  ),
);

/** The runs' repository for the runner only, whose `putItem` dies once `writes` items are written: a defect of the work. */
const dyingPutItem = (writes: number) =>
  Layer.effect(
    QualityRunsRepo,
    Effect.gen(function* () {
      const repo = yield* QualityRunsRepo;
      const written = yield* Ref.make(0);
      return QualityRunsRepo.of({
        ...repo,
        putItem: (runId, item) =>
          Ref.getAndUpdate(written, Num.increment).pipe(
            Effect.flatMap((n) => (n >= writes ? Effect.die(new Error('disk I/O error')) : repo.putItem(runId, item))),
          ),
      });
    }),
  );

/** The id of a new profile: what a run needs to be resumed. */
const newProfile = Effect.flatMap(ProfilesRepo, (profiles) =>
  profiles.create({ name: 'A', model: 'm.gguf', host: '127.0.0.1', port: 9, args: [], env: {} }),
).pipe(
  Effect.map((profile) => profile.id),
  Effect.orDie,
);

const targetOf = (stub: QualityStub, profileId: number | null = null): ChatTarget => ({
  host: '127.0.0.1',
  port: stub.port,
  https: false,
  prefix: '',
  apiKey: null,
  profileId,
  modelPath: '/m.gguf',
});

/** The prompt of a chat request's body. */
const promptOf = (body: unknown): string =>
  (body as { messages: ReadonlyArray<{ content: string }> }).messages[0]?.content ?? '';

const answerA = (delayMs = 30): QualityReply => ({
  content: 'The sky is teal.\nAnswer: A',
  finishReason: 'stop',
  tokens: 5,
  delayMs,
});

/** `check` repeated every 10 ms until `ok` holds, 10 s at most. */
const waitFor = <A, E, R>(check: Effect.Effect<A, E, R>, ok: (a: A) => boolean) =>
  check.pipe(
    Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: ok }),
    Effect.timeout('10 seconds'),
    Effect.orDie,
  );

const runOf = (id: number) =>
  Effect.flatMap(QualityRunsRepo, (repo) => repo.get(id)).pipe(Effect.flatMap(Effect.fromOption), Effect.orDie);

/** The run once it ended. */
const ended = (id: number) => waitFor(runOf(id), (run) => run.status !== 'preparing' && run.status !== 'running');

const byQuestion = Order.mapInput(
  Order.String,
  (item: { readonly questionId: string; readonly sample: number }) => `${item.questionId}#${item.sample}`,
);

/** The items of a run, by question then sample. */
const itemsOf = (id: number) =>
  Effect.flatMap(QualityRunsRepo, (repo) => repo.items(id)).pipe(Effect.map((items) => Arr.sort(items, byQuestion)));

const listRuns = Effect.flatMap(QualityRunsRepo, (repo) => repo.list);

const published = Effect.flatMap(Published, Ref.get);
const runStatuses = (id: number) =>
  Effect.map(published, (all) =>
    Arr.flatMap(all, (m) => (m.type === 'quality-run' && m.payload.id === id ? [m.payload.status] : [])),
  );
const lastLive = Effect.map(published, (all) =>
  Arr.last(Arr.flatMap(all, (m) => (m.type === 'quality-progress' ? [m.payload] : []))),
);

/** The lives published for run `id`, in order. */
const livesOf = (id: number) =>
  Effect.map(published, (all) =>
    Arr.flatMap(all, (m) => (m.type === 'quality-progress' && m.payload?.runId === id ? [m.payload] : [])),
  );

/** No run holds the runner nor the lock: a benchmark's claim goes through. */
const free = Effect.fnUntraced(function* (runner: QualityRunner['Service']) {
  const lock = yield* ServerLock;
  yield* waitFor(runner.current, (id) => id === null);
  const held = yield* lock.qualityRunning;
  assert.isFalse(held);
  const claim = yield* lock.forBench(Effect.void).pipe(Effect.result);
  assert.isTrue(Result.isSuccess(claim));
  const live = yield* runner.live;
  assert.isNull(live);
});

layer(Base, { excludeTestServices: true, buildPerTest: true })('QualityRunner', (it) => {
  it.effect('a run asks its questions up to the slots, grades them and ends done', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA() });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)) });
      const run = yield* runner.start(REQUEST);
      assert.deepStrictEqual(
        [run.status, run.counts.total, run.concurrency, run.samples, run.promptVersion],
        ['preparing', 4, 2, 1, PROMPT_VERSION],
      );
      assert.deepStrictEqual(run.server.props, PROPS);
      assert.deepStrictEqual(
        [run.server.profileId, run.server.command, run.server.modelPath],
        [profileId, null, '/m.gguf'],
      );
      const done = yield* ended(run.id);
      assert.strictEqual(done.status, 'done');
      assert.deepStrictEqual(done.counts, {
        total: 4,
        done: 4,
        correct: 2,
        wrong: 2,
        unparsed: 0,
        truncated: 0,
        error: 0,
      });
      assert.deepStrictEqual([done.datasetVersion, done.tokens, done.error], ['test-v1', 20, null]);
      assert.isNotNull(done.startedAt);
      assert.isNotNull(done.finishedAt);
      const items = yield* itemsOf(run.id);
      assert.deepStrictEqual(
        Arr.map(items, (i) => [i.questionId, i.status, i.extracted, i.expected]),
        [
          ['q1', 'correct', 'A', 'A'],
          ['q2', 'wrong', 'A', 'B'],
          ['q3', 'correct', 'A', 'A'],
          ['q4', 'wrong', 'A', 'C'],
        ],
      );
      assert.strictEqual(items[0]?.content, 'The sky is teal.\nAnswer: A');
      const interval = runInterval(items, 1);
      assert.deepStrictEqual([done.score, done.low, done.high], [interval?.score, interval?.low, interval?.high]);
      // `total_slots: 2`: two requests at once, never more.
      assert.strictEqual(llama.peak(), 2);
      // No sampling setting sent: the server's; `max_tokens` capped by the slot's context.
      for (const body of llama.bodies()) {
        const { messages: _, ...rest } = body as Record<string, unknown>;
        assert.deepStrictEqual(rest, { stream: true, max_tokens: 4096 });
      }
      const statuses = yield* runStatuses(run.id);
      assert.deepStrictEqual(statuses, ['preparing', 'running', 'done']);
      const live = yield* lastLive;
      assert.deepStrictEqual(live, Option.some(null));
      yield* free(runner);
      // A run that is done has nothing to resume; an unknown one is not found.
      const again = yield* Effect.flip(runner.resume(run.id));
      assert.strictEqual(again._tag, 'QualityNothingToResume');
      const missing = yield* Effect.flip(runner.resume(run.id + 100));
      assert.strictEqual(missing._tag, 'QualityRunNotFound');
    }),
  );

  it.effect('the sampling set on the run is sent with every request', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({
        benchmark: 'mmlu-pro',
        size: 2,
        samples: 2,
        concurrency: 1,
        sampling: { maxTokens: 64, temperature: 0, seed: 42 },
      });
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.total, done.counts.done, done.concurrency], ['done', 4, 4, 1]);
      assert.deepStrictEqual(done.sampling, { maxTokens: 64, temperature: 0, seed: 42 });
      assert.strictEqual(llama.bodies().length, 4);
      for (const body of llama.bodies()) {
        const { messages: _, seed: _seed, ...others } = body as Record<string, unknown>;
        assert.deepStrictEqual(others, { stream: true, max_tokens: 64, temperature: 0 });
      }
      // The second sample of a question has the next seed.
      assert.deepStrictEqual(
        Arr.map(llama.bodies(), (body) => (body as Record<string, unknown>).seed),
        [42, 42, 43, 43],
      );
      const items = yield* itemsOf(run.id);
      assert.deepStrictEqual(
        Arr.map(items, (i) => `${i.questionId}#${i.sample}`),
        ['q1#0', 'q1#1', 'q2#0', 'q2#1'],
      );
    }),
  );

  it.effect('a reply cut by the token limit is truncated, whatever its reasoning said', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({
        props: PROPS,
        reply: () => ({ content: '', reasoning: 'long thought', finishReason: 'length', tokens: 4096 }),
      });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.strictEqual(done.status, 'done');
      assert.deepStrictEqual([done.counts.truncated, done.counts.wrong, done.counts.correct], [4, 4, 0]);
      const items = yield* itemsOf(run.id);
      assert.deepStrictEqual(
        Arr.map(items, (i) => [i.status, i.content, i.extracted, i.tokens]),
        Arr.replicate(['truncated', '', null, 4096], 4),
      );
    }),
  );

  it.effect('props without total_slots: one request at a time', () =>
    Effect.gen(function* () {
      const { total_slots: _, ...props } = PROPS;
      const llama = yield* qualityStub({ props, reply: () => answerA() });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start(REQUEST);
      assert.strictEqual(run.concurrency, 1);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.done], ['done', 4]);
      assert.strictEqual(llama.peak(), 1);
    }),
  );

  it.effect('a concurrency asked above the slots is capped to them, and stored so', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: { ...PROPS, total_slots: 1 }, reply: () => answerA() });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({ ...REQUEST, concurrency: 4 });
      assert.strictEqual(run.concurrency, 1);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.done, done.concurrency], ['done', 4, 1]);
      assert.strictEqual(llama.peak(), 1);
      // Below the slots, the request's is kept.
      const fewer = yield* runner.start({ ...REQUEST, concurrency: 1 });
      assert.strictEqual(fewer.concurrency, 1);
      yield* ended(fewer.id);
    }),
  );

  it.effect('two starts at once: one run, one QualityRunning', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA() });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const both = yield* Effect.all([runner.start(REQUEST), runner.start(REQUEST)], {
        concurrency: 'unbounded',
        mode: 'result',
      });
      const runs = Arr.flatMap(both, (r) => (Result.isSuccess(r) ? [r.success] : []));
      const refused = Arr.flatMap(both, (r) => (Result.isFailure(r) ? [r.failure._tag] : []));
      assert.strictEqual(runs.length, 1);
      assert.deepStrictEqual(refused, ['QualityRunning']);
      const [run] = runs as [QualityRun];
      const done = yield* ended(run.id);
      assert.strictEqual(done.status, 'done');
      const all = yield* listRuns;
      assert.strictEqual(all.length, 1);
      yield* free(runner);
    }),
  );

  it.effect('no server: ServerNotReady, nothing stored, the lock given back', () =>
    Effect.gen(function* () {
      const runner = yield* runnerWith({ target: Effect.succeedNone });
      const refused = yield* Effect.flip(runner.start(REQUEST));
      assert.deepStrictEqual([refused._tag, refused.message], ['ServerNotReady', 'llama-server is not ready']);
      // A port nothing listens on: `/props` does not answer.
      const port = yield* freePort;
      const silent = yield* runnerWith({
        target: Effect.succeedSome({
          host: '127.0.0.1',
          port,
          https: false,
          prefix: '',
          apiKey: null,
          profileId: null,
          modelPath: null,
        }),
      });
      const unanswered = yield* Effect.flip(silent.start(REQUEST));
      assert.strictEqual(unanswered._tag, 'ServerNotReady');
      const all = yield* listRuns;
      assert.strictEqual(all.length, 0);
      yield* free(runner);
    }),
  );

  it.effect('an external server is refused, to start and to resume: nothing asked, the lock given back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA() });
      const supervisor = yield* Supervisor;
      const detected = yield* supervisor.detectExternal(llama.port);
      assert.isTrue(detected);
      const runner = yield* runnerWith({ target: null });
      const refusal = [
        'ExternalServerRunning',
        `An external llama-server is running on port ${llama.port}: stop it first`,
      ];
      const refused = yield* Effect.flip(runner.start(REQUEST));
      assert.deepStrictEqual([refused._tag, refused.message], refusal);
      // A run asked of an external server when that was possible: still there, as it was.
      const repo = yield* QualityRunsRepo;
      const created = yield* repo.create(storedOn());
      const stopped = yield* repo.setStatus(created.id, 'interrupted', { finishedAt: 1 });
      const resumed = yield* Effect.flip(runner.resume(created.id));
      assert.deepStrictEqual([resumed._tag, resumed.message], refusal);
      const all = yield* listRuns;
      assert.deepStrictEqual(all, [stopped]);
      assert.strictEqual(llama.bodies().length, 0);
      yield* free(runner);
    }),
  );

  it.effect('the server going away interrupts the run; a resume asks only what is missing', () =>
    Effect.gen(function* () {
      let asked = 0;
      const llama = yield* qualityStub({
        props: { ...PROPS, total_slots: 1 },
        reply: () => {
          asked++;
          // The third reply never comes in time: the server goes down while it is written.
          return asked === 3 ? answerA(10_000) : answerA(0);
        },
      });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)) });
      const run = yield* runner.start(REQUEST);
      yield* waitFor(
        Effect.sync(() => llama.bodies().length),
        (n) => n === 3,
      );
      yield* llama.down;
      const stopped = yield* ended(run.id);
      assert.deepStrictEqual(
        [stopped.status, stopped.error],
        ['interrupted', { tag: 'LlamaUnreachable', message: 'llama-server stopped during the run' }],
      );
      const kept = yield* itemsOf(run.id);
      assert.deepStrictEqual(
        Arr.map(kept, (i) => i.questionId),
        ['q1', 'q2'],
      );
      yield* free(runner);

      yield* llama.up;
      yield* Effect.sleep('50 millis');
      const resumed = yield* runner.resume(run.id);
      assert.deepStrictEqual([resumed.status, resumed.error, resumed.finishedAt], ['preparing', null, null]);
      // The time it spent stopped is kept apart, out of its duration.
      assert.isAtLeast(resumed.pausedMs, 50);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.done, done.counts.correct], ['done', 4, 2]);
      assert.strictEqual(done.startedAt, stopped.startedAt);
      // Asked again: the question cut short and the one never asked, not the two kept.
      const again = Arr.map(Arr.drop(llama.bodies(), 3), promptOf);
      assert.strictEqual(again.length, 2);
      assert.isTrue(Arr.every(again, (prompt) => Str.includes('Zorb3')(prompt) || Str.includes('Zorb4')(prompt)));
      const statuses = yield* runStatuses(run.id);
      assert.deepStrictEqual(statuses, ['preparing', 'running', 'interrupted', 'preparing', 'running', 'done']);
      yield* free(runner);
    }),
  );

  it.effect('another profile seen before an item interrupts the run, and its resume is refused', () =>
    Effect.gen(function* () {
      const profiles = yield* ProfilesRepo;
      const port = yield* freePort;
      const input = { model: 'm.gguf', host: '127.0.0.1', port, args: [], env: {} };
      const a = yield* profiles.create({ name: 'A', ...input }).pipe(Effect.orDie);
      const b = yield* profiles.create({ name: 'B', ...input }).pipe(Effect.orDie);
      let profileId = a.id;
      let asked = 0;
      const llama = yield* qualityStub({
        props: { ...PROPS, total_slots: 1 },
        reply: () => {
          asked++;
          // The second request is in: the server switches to profile B before the third item.
          if (asked === 2) profileId = b.id;
          return answerA(0);
        },
      });
      const runner = yield* runnerWith({ target: Effect.sync(() => Option.some(targetOf(llama, profileId))) });
      const run = yield* runner.start(REQUEST);
      assert.deepStrictEqual([run.server.profileId, run.server.profileName], [a.id, 'A']);
      const stopped = yield* ended(run.id);
      assert.deepStrictEqual(
        [stopped.status, stopped.error],
        ['interrupted', { tag: 'QualityConfigChanged', message: 'llama-server now runs another model or profile' }],
      );
      const kept = yield* itemsOf(run.id);
      assert.strictEqual(kept.length, 2);
      assert.strictEqual(llama.bodies().length, 2);
      yield* free(runner);
      const refused = yield* Effect.flip(runner.resume(run.id));
      assert.strictEqual(refused._tag, 'QualityConfigChanged');
      const after = yield* runOf(run.id);
      assert.strictEqual(after.status, 'interrupted');
      yield* free(runner);
    }),
  );

  it.effect('a reply past the item deadline is an error item, timed out, and a resume asks it again', () =>
    Effect.gen(function* () {
      let slowDone = false;
      const llama = yield* qualityStub({
        props: PROPS,
        // Question 2 is too slow the first time it is asked only.
        reply: (body) => {
          const late = Str.includes('Zorb2')(promptOf(body)) && !slowDone;
          if (late) slowDone = true;
          return late ? answerA(5000) : answerA(0);
        },
      });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({
        target: Effect.succeedSome(targetOf(llama, profileId)),
        itemTimeout: '200 millis',
      });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.deepStrictEqual(
        [done.status, done.counts.error, done.counts.done, done.counts.correct],
        ['done', 1, 4, 2],
      );
      const items = yield* itemsOf(run.id);
      const late = Arr.findFirst(items, (i) => i.questionId === 'q2');
      assert.deepStrictEqual(
        Option.map(late, (i) => [i.status, i.content, i.extracted, i.tokens]),
        Option.some(['error', 'timed out', null, null]),
      );
      // Out of the score: two correct of three scored.
      assert.strictEqual(done.score, 2 / 3);
      yield* free(runner);

      // A run done with an error item is resumed: only that item is asked again (R13).
      const asked = llama.bodies().length;
      const resumed = yield* runner.resume(run.id);
      assert.strictEqual(resumed.status, 'preparing');
      const retried = yield* ended(run.id);
      assert.deepStrictEqual(
        [retried.status, retried.counts.error, retried.counts.done, retried.counts.wrong, retried.counts.correct],
        ['done', 0, 4, 2, 2],
      );
      const again = Arr.map(Arr.drop(llama.bodies(), asked), promptOf);
      assert.strictEqual(again.length, 1);
      assert.isTrue(Arr.every(again, Str.includes('Zorb2')));
      const nothing = yield* Effect.flip(runner.resume(run.id));
      assert.strictEqual(nothing._tag, 'QualityNothingToResume');
      yield* free(runner);
    }),
  );

  it.effect('an error reply of any length is stored within the content limit', () =>
    Effect.gen(function* () {
      const body = Arr.join(Arr.replicate('x', 20_000), '');
      const llama = yield* qualityStub({
        props: PROPS,
        reply: () => ({ ...answerA(0), error: { status: 500, body } }),
      });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.error], ['done', 4]);
      const items = yield* itemsOf(run.id);
      for (const item of items) {
        assert.isTrue(Str.startsWith('llama-server: HTTP 500')(item.content));
        // Its start and its end, 8 KiB, with the line that says how much was cut between them.
        assert.isTrue(Str.includes(' bytes cut …]')(item.content));
        assert.isAtMost(new TextEncoder().encode(item.content).length, 8192 + 64);
      }
    }),
  );

  it.effect('a live the throttle dropped is published once its quiet period ends', () =>
    Effect.gen(function* () {
      // Three quick replies, then a slow one: without a trailing publication the progress would stay at the first.
      const llama = yield* qualityStub({
        props: { ...PROPS, total_slots: 1 },
        reply: (body) => (Str.includes('Zorb4')(promptOf(body)) ? answerA(1500) : answerA(0)),
      });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)), liveThrottle: '300 millis' });
      const run = yield* runner.start(REQUEST);
      yield* waitFor(
        Effect.sync(() => llama.bodies().length),
        (n) => n === 4,
      );
      const progress = yield* waitFor(lastLive, (live) => Option.exists(live, (l) => l?.done === 3));
      assert.deepStrictEqual(
        Option.map(progress, (l) => [l?.runId, l?.done, l?.total]),
        Option.some([run.id, 3, 4]),
      );
      const done = yield* ended(run.id);
      assert.strictEqual(done.status, 'done');
    }),
  );

  it.effect('cancel saves the run cancelled, writes no item after it and gives the lock back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: { ...PROPS, total_slots: 2 }, reply: () => answerA(150) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({ benchmark: 'mmlu-pro', size: 6 });
      yield* waitFor(itemsOf(run.id), (items) => items.length >= 1);
      yield* runner.cancel(run.id);
      // The cancel waits for the run's end: nothing holds the runner any more, and nothing more is asked.
      const after = yield* runner.current;
      assert.isNull(after);
      // A request sent just before the cancel may still reach the stub: counted once it had the time to.
      yield* Effect.sleep('100 millis');
      const asked = llama.bodies().length;
      const cancelled = yield* runOf(run.id);
      assert.deepStrictEqual([cancelled.status, cancelled.error], ['cancelled', null]);
      assert.isNotNull(cancelled.finishedAt);
      const written = (yield* itemsOf(run.id)).length;
      assert.isBelow(written, 6);
      yield* free(runner);
      yield* Effect.sleep('400 millis');
      const later = yield* itemsOf(run.id);
      assert.strictEqual(later.length, written);
      assert.strictEqual(llama.bodies().length, asked);
      const still = yield* runOf(run.id);
      assert.strictEqual(still.status, 'cancelled');
      const live = yield* lastLive;
      assert.deepStrictEqual(live, Option.some(null));
      const again = yield* Effect.flip(runner.cancel(run.id));
      assert.strictEqual(again._tag, 'QualityRunNotRunning');
      const missing = yield* Effect.flip(runner.cancel(run.id + 100));
      assert.strictEqual(missing._tag, 'QualityRunNotFound');
    }),
  );

  it.effect('a dataset that cannot be read fails the run with its error, and gives the lock back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA() });
      const gated = Layer.succeed(
        QualityDatasets,
        QualityDatasets.of({
          load: () => Effect.fail(HfGated.make({ message: 'Accept the terms of Idavidrein/gpqa first' })),
          cached: () => Effect.succeed(false),
          atVersion: () => Effect.succeedNone,
        }),
      );
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)), datasets: gated });
      const run = yield* runner.start({ benchmark: 'gpqa-diamond', size: 50 });
      const failed = yield* ended(run.id);
      assert.deepStrictEqual(
        [failed.status, failed.error],
        ['failed', { tag: 'HfGated', message: 'Accept the terms of Idavidrein/gpqa first' }],
      );
      assert.strictEqual(llama.bodies().length, 0);
      yield* free(runner);
    }),
  );

  it.effect('a work that dies on a defect saves the run failed and gives the lock back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: { ...PROPS, total_slots: 1 }, reply: () => answerA(0) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)), putItemDiesAfter: 1 });
      const run = yield* runner.start(REQUEST);
      const failed = yield* ended(run.id);
      assert.deepStrictEqual(
        [failed.status, failed.error],
        ['failed', { tag: 'InternalError', message: 'internal error: disk I/O error' }],
      );
      const items = yield* itemsOf(run.id);
      assert.strictEqual(items.length, 1);
      const live = yield* lastLive;
      assert.deepStrictEqual(live, Option.some(null));
      yield* free(runner);
    }),
  );

  it.effect('cancel while the dataset is read: cancelled, nothing asked, the lock given back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      const gate = yield* Deferred.make<void>();
      const slow = Layer.succeed(
        QualityDatasets,
        QualityDatasets.of({
          load: () => Deferred.await(gate).pipe(Effect.as(DATASET)),
          cached: () => Effect.succeed(true),
          atVersion: () => Effect.succeedNone,
        }),
      );
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)), datasets: slow });
      const run = yield* runner.start(REQUEST);
      assert.strictEqual(run.status, 'preparing');
      yield* runner.cancel(run.id);
      const cancelled = yield* runOf(run.id);
      assert.deepStrictEqual([cancelled.status, cancelled.error], ['cancelled', null]);
      yield* free(runner);
      // The dataset arrives after the cancel: nothing is asked or written.
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.sleep('200 millis');
      const items = yield* itemsOf(run.id);
      assert.deepStrictEqual([items.length, llama.bodies().length], [0, 0]);
      const after = yield* runOf(run.id);
      assert.strictEqual(after.status, 'cancelled');
    }),
  );

  it.effect(
    'a delete is refused while the run prepares; once cancelled, it is deleted and quality-deleted published',
    () =>
      Effect.gen(function* () {
        const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
        const gate = yield* Deferred.make<void>();
        const slow = Layer.succeed(
          QualityDatasets,
          QualityDatasets.of({
            load: () => Deferred.await(gate).pipe(Effect.as(DATASET)),
            cached: () => Effect.succeed(true),
            atVersion: () => Effect.succeedNone,
          }),
        );
        const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)), datasets: slow });
        const run = yield* runner.start(REQUEST);
        assert.strictEqual(run.status, 'preparing');
        const refused = yield* Effect.flip(runner.remove(run.id));
        assert.deepStrictEqual(
          [refused._tag, refused.message],
          ['QualityRunStillRunning', 'This quality run is still running: cancel it first'],
        );
        const kept = yield* runOf(run.id);
        assert.strictEqual(kept.status, 'preparing');
        yield* runner.cancel(run.id);
        yield* runner.remove(run.id);
        const gone = yield* Effect.flatMap(QualityRunsRepo, (repo) => repo.get(run.id));
        assert.isTrue(Option.isNone(gone));
        const deleted = yield* Effect.map(published, (all) =>
          Arr.flatMap(all, (m) => (m.type === 'quality-deleted' ? [m.payload] : [])),
        );
        assert.deepStrictEqual(deleted, [{ id: run.id }]);
        const missing = yield* Effect.flip(runner.remove(run.id));
        assert.deepStrictEqual([missing._tag, missing.message], ['QualityRunNotFound', 'Quality run not found']);
        yield* free(runner);
      }),
  );

  it.effect('a cancel right after the start, twice at once: one cancels, the lock is given back', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(100) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({ benchmark: 'mmlu-pro', size: 6 });
      // No wait: the run's fiber may not have run its first step yet.
      const both = yield* Effect.all([runner.cancel(run.id), runner.cancel(run.id)], {
        concurrency: 'unbounded',
        mode: 'result',
      });
      const refused = Arr.flatMap(both, (r) => (Result.isFailure(r) ? [r.failure._tag] : []));
      assert.deepStrictEqual(refused, ['QualityRunNotRunning']);
      const cancelled = yield* runOf(run.id);
      assert.strictEqual(cancelled.status, 'cancelled');
      yield* free(runner);
    }),
  );

  it.effect('a resume whose dataset cannot be read is refused with its error, the run left as it was', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      // The first read fails; the next ones give the run's version.
      const reads = yield* Ref.make(0);
      const flaky = Layer.succeed(
        QualityDatasets,
        QualityDatasets.of({
          load: () =>
            Ref.getAndUpdate(reads, Num.increment).pipe(
              Effect.flatMap((n) =>
                n === 0
                  ? Effect.fail(HfUnreachable.make({ message: 'Hugging Face unreachable: offline' }))
                  : Effect.succeed(DATASET),
              ),
            ),
          cached: () => Effect.succeed(true),
          atVersion: () => Effect.succeedNone,
        }),
      );
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)), datasets: flaky });
      const repo = yield* QualityRunsRepo;
      const created = yield* repo.create(storedOn(profileId));
      const error = { tag: 'LlamaUnreachable', message: 'llama-server stopped during the run' };
      const stopped = yield* repo.setStatus(created.id, 'interrupted', { error, finishedAt: 1 });
      const refused = yield* Effect.flip(runner.resume(created.id));
      assert.deepStrictEqual([refused._tag, refused.message], ['HfUnreachable', 'Hugging Face unreachable: offline']);
      const after = yield* runOf(created.id);
      assert.deepStrictEqual(after, stopped);
      const statuses = yield* runStatuses(created.id);
      assert.deepStrictEqual(statuses, []);
      assert.strictEqual(llama.bodies().length, 0);
      yield* free(runner);
      // Once the dataset reads, the same run resumes.
      yield* runner.resume(created.id);
      const done = yield* ended(created.id);
      assert.deepStrictEqual([done.status, done.datasetVersion, done.counts.done], ['done', 'test-v1', 4]);
      yield* free(runner);
    }),
  );

  it.effect('a resume of a run stopped before its dataset was read stays resumable when the dataset fails', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      const reads = yield* Ref.make(0);
      const flaky = Layer.succeed(
        QualityDatasets,
        QualityDatasets.of({
          load: () =>
            Ref.getAndUpdate(reads, Num.increment).pipe(
              Effect.flatMap((n) =>
                n === 0 ? Effect.fail(HfGated.make({ message: 'Accept the terms first' })) : Effect.succeed(DATASET),
              ),
            ),
          cached: () => Effect.succeed(true),
          atVersion: () => Effect.succeedNone,
        }),
      );
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)), datasets: flaky });
      const repo = yield* QualityRunsRepo;
      // Cancelled while it prepared: no dataset version, no item.
      const created = yield* repo.create({ ...storedOn(profileId), datasetVersion: '' });
      yield* repo.setStatus(created.id, 'cancelled', { finishedAt: 1 });
      // Its dataset is read by the work, after the 202.
      const resumed = yield* runner.resume(created.id);
      assert.strictEqual(resumed.status, 'preparing');
      const stopped = yield* ended(created.id);
      assert.deepStrictEqual(
        [stopped.status, stopped.error, stopped.datasetVersion],
        ['interrupted', { tag: 'HfGated', message: 'Accept the terms first' }, ''],
      );
      yield* free(runner);
      // Not `failed`: it is resumed again, and goes to its end.
      yield* runner.resume(created.id);
      const done = yield* ended(created.id);
      assert.deepStrictEqual(
        [done.status, done.error, done.datasetVersion, done.counts.done],
        ['done', null, 'test-v1', 4],
      );
      yield* free(runner);
    }),
  );

  it.effect('the live counts the stored items, errors included, across a resume that retries one', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(20) });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)) });
      const repo = yield* QualityRunsRepo;
      // Interrupted after two items, one of them an error: two left, one to ask again.
      const created = yield* repo.create(storedOn(profileId));
      const base = { sample: 0, expected: 'A', durationMs: 10 };
      yield* repo.putItem(created.id, {
        ...base,
        questionId: 'q1',
        status: 'correct',
        extracted: 'A',
        tokens: 5,
        content: 'Answer: A',
      });
      yield* repo.putItem(created.id, {
        ...base,
        questionId: 'q2',
        status: 'error',
        extracted: null,
        tokens: null,
        content: 'timed out',
      });
      yield* repo.setStatus(created.id, 'interrupted', { finishedAt: 1, startedAt: 1 });
      const resumed = yield* runner.resume(created.id);
      assert.deepStrictEqual([resumed.counts.done, resumed.counts.error], [2, 1]);
      const done = yield* ended(created.id);
      assert.deepStrictEqual([done.status, done.counts.done, done.counts.error], ['done', 4, 0]);
      yield* free(runner);
      const lives = yield* Effect.map(published, (all) =>
        Arr.flatMap(all, (m) =>
          m.type === 'quality-progress' && m.payload !== null && m.payload.runId === created.id ? [m.payload] : [],
        ),
      );
      // The start and `running` (the run's `counts.done`), then one per item: the retried error is not counted twice.
      assert.deepStrictEqual(
        Arr.map(lives, (l) => [l.done, l.total]),
        [[2, 4], [2, 4], ...Arr.map(Arr.drop(lives, 2), (l) => [l.done, 4])],
      );
      assert.strictEqual(lives.length, 5);
      const dones = Arr.map(lives, (l) => l.done);
      assert.isTrue(Arr.every(Arr.zip(dones, Arr.drop(dones, 1)), ([x, y]) => x <= y));
      assert.deepStrictEqual(
        Option.map(Arr.last(lives), (l) => [l.done, l.correct, l.etaMs]),
        Option.some([4, 2, 0]),
      );
    }),
  );

  it.effect('the live counts each outcome and the running score', () =>
    Effect.gen(function* () {
      // q1 right, q2 wrong, q3 without an answer line, q4 cut by the token limit.
      const reply = (body: unknown): QualityReply => {
        const prompt = promptOf(body);
        if (Str.includes('Zorb3?')(prompt)) return { ...answerA(), content: 'The sky is teal.' };
        if (Str.includes('Zorb4?')(prompt)) return { ...answerA(), content: 'The sky', finishReason: 'length' };
        return answerA();
      };
      const llama = yield* qualityStub({ props: PROPS, reply });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start(REQUEST);
      yield* ended(run.id);
      yield* free(runner);
      const lives = yield* livesOf(run.id);
      const last = Arr.last(lives);
      assert.deepStrictEqual(
        Option.map(last, (l) => [l.done, l.correct, l.unparsed, l.truncated, l.error, l.score]),
        Option.some([4, 1, 1, 1, 0, 0.25]),
      );
      const { low, high } = wilson(1, 4);
      assert.deepStrictEqual(
        Option.map(last, (l) => [l.low, l.high]),
        Option.some([low, high]),
      );
    }),
  );

  it.effect("a resume's first live counts the kept items", () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(20) });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)) });
      const repo = yield* QualityRunsRepo;
      // Interrupted after two items: q1 right, q2 wrong.
      const created = yield* repo.create(storedOn(profileId));
      const base = { sample: 0, expected: 'A', durationMs: 10, extracted: 'A', tokens: 5, content: 'Answer: A' };
      yield* repo.putItem(created.id, { ...base, questionId: 'q1', status: 'correct' });
      yield* repo.putItem(created.id, { ...base, questionId: 'q2', expected: 'B', status: 'wrong' });
      yield* repo.setStatus(created.id, 'interrupted', { finishedAt: 1, startedAt: 1 });
      yield* runner.resume(created.id);
      yield* ended(created.id);
      yield* free(runner);
      const lives = yield* livesOf(created.id);
      // The start and `running`, before any new item.
      assert.deepStrictEqual(
        Arr.map(Arr.take(lives, 2), (l) => [l.done, l.correct, l.score]),
        [
          [2, 1, 0.5],
          [2, 1, 0.5],
        ],
      );
    }),
  );

  it.effect('a run asked with other prompts, or of another dataset version, is not resumed', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      const profileId = yield* newProfile;
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profileId)) });
      const repo = yield* QualityRunsRepo;
      const stopped = Effect.fnUntraced(function* (fields: Partial<NewQualityRun>) {
        const run = yield* repo.create({ ...storedOn(profileId), ...fields });
        return yield* repo.setStatus(run.id, 'interrupted', { finishedAt: 1 });
      });
      const message = 'The prompts or the dataset of this benchmark changed since this run: start a new run';
      const oldPrompts = yield* stopped({ promptVersion: PROMPT_VERSION - 1 });
      const prompts = yield* Effect.flip(runner.resume(oldPrompts.id));
      assert.deepStrictEqual([prompts._tag, prompts.message], ['QualityConfigChanged', message]);
      const oldDataset = yield* stopped({ datasetVersion: 'test-v0' });
      const dataset = yield* Effect.flip(runner.resume(oldDataset.id));
      assert.deepStrictEqual([dataset._tag, dataset.message], ['QualityConfigChanged', message]);
      yield* free(runner);
      assert.strictEqual(llama.bodies().length, 0);
      // The same version: resumed, its version kept.
      const same = yield* stopped({ datasetVersion: 'test-v1' });
      yield* runner.resume(same.id);
      const done = yield* ended(same.id);
      assert.deepStrictEqual([done.status, done.datasetVersion, done.counts.done], ['done', 'test-v1', 4]);
    }),
  );

  it.effect('an edit of the running profile does not stop the run: what runs is compared', () =>
    Effect.gen(function* () {
      const profiles = yield* ProfilesRepo;
      const port = yield* freePort;
      const a = yield* profiles
        .create({ name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: [], env: {} })
        .pipe(Effect.orDie);
      // As `chatTarget` resolves it: the profile's model as it is now, edited after the second request.
      let model = '/models/m.gguf';
      let asked = 0;
      const llama = yield* qualityStub({
        props: { ...PROPS, total_slots: 1 },
        reply: () => {
          asked++;
          if (asked === 2) model = '/models/other.gguf';
          return answerA(0);
        },
      });
      const runner = yield* runnerWith({
        target: Effect.sync(() => Option.some({ ...targetOf(llama, a.id), modelPath: model })),
      });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.error, done.counts.done], ['done', null, 4]);
    }),
  );

  it.effect('on a managed llama-server, its profile edited then deleted during the run: the run ends done', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const profiles = yield* ProfilesRepo;
      const supervisor = yield* Supervisor;
      yield* settings.patch({ binary: FAKE }).pipe(Effect.orDie);
      const port = yield* freePort;
      // Replies of about 60 words, 5 ms apart: each item takes some 300 ms.
      const env = { FAKE_CHAT_DELAY_MS: '5', FAKE_LOAD_MS: '50' };
      const input = { name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: [], env };
      const profile = yield* profiles.create(input).pipe(Effect.orDie);
      const cmd = yield* buildCommand({ profile, settings: yield* settings.get });
      yield* supervisor.start(cmd).pipe(Effect.orDie);
      const pid = yield* readyPid;
      const runner = yield* runnerWith({ target: null });
      const run = yield* runner.start(REQUEST);
      assert.deepStrictEqual([run.server.profileId, run.server.command], [profile.id, cmd.display]);
      yield* waitFor(itemsOf(run.id), Arr.isReadonlyArrayNonEmpty);
      yield* profiles.update({ id: profile.id, input: { ...input, model: 'other.gguf' } }).pipe(Effect.orDie);
      yield* waitFor(itemsOf(run.id), (items) => items.length >= 2);
      yield* profiles.remove(profile.id).pipe(Effect.orDie);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.error, done.counts.done], ['done', null, 4]);
      yield* supervisor.stop;
      assert.isFalse(pidAlive(pid));
    }),
  );

  it.effect('a run on a llama-server with an API key asks its questions with it (#236)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const profiles = yield* ProfilesRepo;
      const supervisor = yield* Supervisor;
      yield* settings.patch({ binary: FAKE }).pipe(Effect.orDie);
      const port = yield* freePort;
      const env = { FAKE_CHAT_DELAY_MS: '0', FAKE_LOAD_MS: '50', LLAMA_API_KEY: 'k-profile' };
      const input = { name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: [], env };
      const profile = yield* profiles.create(input).pipe(Effect.orDie);
      const cmd = yield* buildCommand({ profile, settings: yield* settings.get });
      yield* supervisor.start(cmd).pipe(Effect.orDie);
      yield* readyPid;
      const runner = yield* runnerWith({ target: null });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.done, done.counts.error], ['done', 4, 0]);
      yield* supervisor.stop;
    }),
  );

  it.effect('a run on a llama-server with a self-signed certificate asks its questions over HTTPS (#238)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const profiles = yield* ProfilesRepo;
      const supervisor = yield* Supervisor;
      yield* settings.patch({ binary: FAKE }).pipe(Effect.orDie);
      const port = yield* freePort;
      const env = { FAKE_CHAT_DELAY_MS: '0', FAKE_LOAD_MS: '50' };
      const input = { name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: TLS_ARGS, env };
      const profile = yield* profiles.create(input).pipe(Effect.orDie);
      const cmd = yield* buildCommand({ profile, settings: yield* settings.get });
      yield* supervisor.start(cmd).pipe(Effect.orDie);
      yield* readyPid;
      const runner = yield* runnerWith({ target: null });
      const run = yield* runner.start(REQUEST);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.counts.done, done.counts.error], ['done', 4, 0]);
      yield* supervisor.stop;
    }),
  );

  it.effect('the same profile relaunched with another command line during the run stops it', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const profiles = yield* ProfilesRepo;
      const supervisor = yield* Supervisor;
      yield* settings.patch({ binary: FAKE }).pipe(Effect.orDie);
      const port = yield* freePort;
      const input = { name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: [], env: {} };
      const profile = yield* profiles.create(input).pipe(Effect.orDie);
      const cmd = yield* buildCommand({ profile, settings: yield* settings.get });
      yield* supervisor.start(cmd).pipe(Effect.orDie);
      yield* readyPid;
      // The stub answers for the profile, so the relaunch does not cut a request: only the command line differs.
      const llama = yield* qualityStub({ props: { ...PROPS, total_slots: 1 }, reply: () => answerA(150) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama, profile.id)) });
      const run = yield* runner.start(REQUEST);
      assert.strictEqual(run.server.command, cmd.display);
      yield* waitFor(itemsOf(run.id), Arr.isReadonlyArrayNonEmpty);
      const edited = yield* profiles
        .update({ id: profile.id, input: { ...input, args: ['-c', '8192'] } })
        .pipe(Effect.orDie);
      const relaunched = yield* buildCommand({ profile: edited, settings: yield* settings.get });
      yield* supervisor.switchTo(relaunched).pipe(Effect.orDie);
      const stopped = yield* ended(run.id);
      assert.deepStrictEqual(
        [stopped.status, stopped.error],
        ['interrupted', { tag: 'QualityConfigChanged', message: 'llama-server now runs another model or profile' }],
      );
      const pid = yield* readyPid;
      yield* supervisor.stop;
      assert.isFalse(pidAlive(pid));
    }),
  );

  it.effect('a size beyond the dataset asks every question once, its total corrected', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({ props: PROPS, reply: () => answerA(0) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({ benchmark: 'mmlu-pro', size: 10 });
      assert.strictEqual(run.counts.total, 10);
      const done = yield* ended(run.id);
      assert.deepStrictEqual([done.status, done.size, done.counts.total, done.counts.done], ['done', 10, 6, 6]);
      assert.strictEqual(llama.bodies().length, 6);
    }),
  );

  it.effect('a run left running in the database is interrupted when the runner is built', () =>
    Effect.gen(function* () {
      const repo = yield* QualityRunsRepo;
      const created = yield* repo.create(storedOn());
      yield* repo.setStatus(created.id, 'running', { startedAt: 1 });
      yield* runnerWith({ target: Effect.succeedNone });
      const after = yield* runOf(created.id);
      assert.deepStrictEqual(
        [after.status, after.error],
        ['interrupted', { tag: 'Interrupted', message: 'interrupted (llama-webui stopped)' }],
      );
    }),
  );

  it.effect('the shutdown step saves the run interrupted; the next start finds no run left running', () =>
    Effect.gen(function* () {
      const shutdown = yield* Shutdown;
      const llama = yield* qualityStub({ props: { ...PROPS, total_slots: 1 }, reply: () => answerA(150) });
      const runner = yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const run = yield* runner.start({ benchmark: 'mmlu-pro', size: 6 });
      yield* waitFor(itemsOf(run.id), (items) => items.length >= 1);
      yield* shutdown.run;
      const stopped = yield* runOf(run.id);
      assert.deepStrictEqual(
        [stopped.status, stopped.error],
        ['interrupted', { tag: 'Interrupted', message: 'interrupted (llama-webui stopped)' }],
      );
      const written = (yield* itemsOf(run.id)).length;
      assert.isBelow(written, 6);
      // The end is published before the hub closes: the run, then no live.
      const statuses = yield* runStatuses(run.id);
      assert.deepStrictEqual(Arr.takeRight(statuses, 1), ['interrupted']);
      const live = yield* lastLive;
      assert.deepStrictEqual(live, Option.some(null));
      yield* free(runner);
      // A start after the step is refused: it would not be saved.
      const late = yield* Effect.flip(runner.start(REQUEST));
      assert.strictEqual(late._tag, 'ServerNotReady');
      yield* runnerWith({ target: Effect.succeedSome(targetOf(llama)) });
      const all = yield* listRuns;
      assert.deepStrictEqual(
        Arr.map(all, (r) => r.status),
        ['interrupted'],
      );
      const left = yield* itemsOf(run.id);
      assert.strictEqual(left.length, written);
    }),
  );
});
