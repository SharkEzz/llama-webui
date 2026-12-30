import { assert, describe, layer } from '@effect/vitest';
import {
  Api,
  compareRuns,
  type QualityItem,
  QualityRun,
  type QualityRunStatus,
  type QualitySamplingStored,
} from '@llama-webui/shared';
import {
  Array as Arr,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  Record as Rec,
  Schedule,
  Schema,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest, HttpServer } from 'effect/http';
import { HttpApiTest } from 'effect/http-api';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { ServerTest } from '../testing/http.ts';
import { type QualityReply, type QualityStub, qualityStub } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { ofType, openWs, type WsClient } from '../testing/ws.ts';
import { WsHub } from '../ws/WsHub.ts';
import { mcqPrompt, PROMPT_VERSION } from './graders/mcq.ts';
import { QualityHandlers } from './http.ts';
import { shuffledChoices } from './order.ts';
import { type Dataset, type McqQuestion, QualityDatasets } from './QualityDatasets.ts';
import { QualityRunner } from './QualityRunner.ts';
import { QualityRunsRepo } from './QualityRunsRepo.ts';

/** No Hugging Face token: neither variable nor file, whatever the shell running the tests has. */
const noToken = ConfigProvider.layerAdd(
  ConfigProvider.fromUnknown({
    // Blank, not empty: an empty value counts as unset, and the environment's token would be read.
    HF_TOKEN: ' ',
    HUGGING_FACE_HUB_TOKEN: ' ',
    HF_TOKEN_PATH: '/nonexistent/lw-quality-http/token',
  }),
  { asPrimary: true },
);

/** The API and `/ws` as the app serves them, on a real server and the services of the app, no llama-server. */
const Served = Layer.merge(ApiRoutes, WsHub.route).pipe(
  serve,
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(noToken),
);

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** The status and (when it is JSON) the value of a raw request; `body` is sent as it is. */
const send = Effect.fnUntraced(function* (method: 'GET' | 'POST' | 'DELETE', path: string, body?: string) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(path);
  const request = body === undefined ? base : HttpClientRequest.bodyText(base, body, 'application/json');
  const res = yield* client.execute(request);
  const text = yield* res.text;
  const isJson = Option.exists(Option.fromNullishOr(res.headers['content-type']), Str.startsWith('application/json'));
  const json: unknown = isJson && Str.isNonEmpty(text) ? yield* parseJson(text) : undefined;
  return { status: res.status, json };
});

/** A JSON reply as the schema reads it: a reply of another shape fails the test. */
const as = <A, I>(schema: Schema.Codec<A, I>, json: unknown) => Schema.decodeUnknownEffect(schema)(json);

/** The status and the reply of a request, compared with what is expected. */
const expectReply = Effect.fnUntraced(function* (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  expected: { readonly status: number; readonly json?: unknown },
  body?: string,
) {
  const res = yield* send(method, path, body);
  assert.deepStrictEqual({ status: res.status, json: res.json }, { status: expected.status, json: expected.json });
});

/** A `/ws` client of the test's server, closed with the test's scope. */
const wsClient = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  const url = `${Str.replace('http', 'ws')(HttpServer.formatAddress(server.address))}/ws`;
  return yield* Effect.acquireRelease(
    Effect.promise(() => openWs(url)),
    (client) => Effect.sync(() => client.socket.close()),
  );
});

/** The next message of `type`, its payload. */
const next = (client: WsClient, type: string) =>
  Effect.promise(() => client.next(ofType(type), 5000)).pipe(
    Effect.map((message) => (message as { readonly payload: unknown }).payload),
  );

/** An item of `question`, its first sample. */
const item = (questionId: string, status: QualityItem['status']): QualityItem => ({
  questionId,
  sample: 0,
  status,
  extracted: status === 'correct' ? 'A' : 'B',
  expected: 'A',
  tokens: 10,
  durationMs: 100,
  content: 'Answer: A',
});

/** A run stored by SQL, as a runner would leave it: `status`, its items written. */
const stored = Effect.fnUntraced(function* (options: {
  readonly benchmark?: 'mmlu-pro' | 'gpqa-diamond';
  readonly status: QualityRunStatus;
  readonly items?: ReadonlyArray<QualityItem>;
  readonly sampling?: QualitySamplingStored;
  readonly promptVersion?: number;
  readonly datasetVersion?: string;
  readonly props?: Readonly<Record<string, unknown>>;
}) {
  const repo = yield* QualityRunsRepo;
  const run = yield* repo.create({
    benchmark: options.benchmark ?? 'mmlu-pro',
    size: 200,
    samples: 1,
    concurrency: 2,
    sampling: options.sampling ?? {},
    server: { profileId: null, profileName: null, command: null, modelPath: '/m.gguf', props: options.props ?? {} },
    modelPath: '/m.gguf',
    profileId: null,
    datasetVersion: options.datasetVersion ?? 'test-v1',
    promptVersion: options.promptVersion ?? PROMPT_VERSION,
    totalItems: options.items?.length ?? 4,
  });
  for (const one of options.items ?? []) yield* repo.putItem(run.id, one);
  if (options.status !== 'preparing') {
    yield* repo.setStatus(run.id, options.status, { startedAt: 1_000, finishedAt: 2_000 });
  }
  return run.id;
});

const ITEMS_A = [item('q1', 'correct'), item('q2', 'wrong'), item('q3', 'correct'), item('q4', 'wrong')];
const ITEMS_B = [item('q1', 'correct'), item('q2', 'correct'), item('q3', 'correct'), item('q5', 'wrong')];

/** A cached question, its four choices and the right one A. */
const subjectQuestion = (id: string, category: string): McqQuestion => ({
  id,
  question: `Invented question ${id}: which colour is the ring of planet Quux?`,
  choices: ['ochre', 'lilac', 'cyan', 'umber'],
  answer: 0,
  category,
});

/** The MMLU-Pro questions of `ITEMS_A` on the disk, in an order other than the one the items were written in. */
const SUBJECTS: Dataset = {
  benchmark: 'mmlu-pro',
  version: 'test-v1',
  questions: [
    subjectQuestion('q2', 'law'),
    subjectQuestion('q1', 'physics'),
    subjectQuestion('q4', 'history'),
    subjectQuestion('q3', 'math'),
  ],
};

/** An invented GPQA question, its right answer first as GPQA stores it. */
const GPQA_QUESTION: McqQuestion = {
  id: 'recZZZ',
  question: 'Invented: how many moons circle the planet Quux?',
  choices: ['Seven', 'Three', 'Nine', 'Twelve'],
  answer: 0,
  category: 'Invented science',
};
const GPQA_VIEW: Dataset = { benchmark: 'gpqa-diamond', version: 'test-v1', questions: [GPQA_QUESTION] };

describe('QualityApi', () => {
  layer(Served, { excludeTestServices: true })('over HTTP, no llama-server', (it) => {
    it.effect(
      'an unknown question is a 404 QualityQuestionNotFound, an unknown run a 404 QualityRunNotFound, a bad question id a 404 RouteNotFound',
      () =>
        Effect.gen(function* () {
          const id = yield* stored({ status: 'done', items: ITEMS_A });
          yield* expectReply('GET', `/api/quality/runs/${id}/questions/q9`, {
            status: 404,
            json: { _tag: 'QualityQuestionNotFound', message: 'Question not found' },
          });
          yield* expectReply('GET', '/api/quality/runs/99999/questions/q1', {
            status: 404,
            json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
          });
          yield* expectReply('GET', '/api/quality/runs/99999/outcomes', {
            status: 404,
            json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
          });
          yield* expectReply('GET', `/api/quality/runs/${id}/questions/a.b`, {
            status: 404,
            json: { _tag: 'RouteNotFound', message: 'Unknown route' },
          });
        }),
    );

    it.effect('the benchmarks: GPQA needs a token that is not there, MMLU-Pro downloads', () =>
      expectReply('GET', '/api/quality/benchmarks', {
        status: 200,
        json: [
          {
            id: 'gpqa-diamond',
            label: 'GPQA Diamond',
            sizes: [50, 100, 198],
            defaultSize: 100,
            gated: true,
            dataset: 'token-required',
          },
          {
            id: 'mmlu-pro',
            label: 'MMLU-Pro',
            sizes: [200, 500, 1000, 12_032],
            defaultSize: 200,
            gated: false,
            dataset: 'download',
          },
        ],
      }),
    );

    it.effect('a size the benchmark does not offer is a 400 RequestInvalid on size', () =>
      Effect.gen(function* () {
        yield* expectReply(
          'POST',
          '/api/quality/runs',
          {
            status: 400,
            json: {
              _tag: 'RequestInvalid',
              message: 'Invalid data: size must be one of 50, 100, 198 (size)',
              issues: [{ path: ['size'], message: 'size must be one of 50, 100, 198' }],
            },
          },
          '{"benchmark":"gpqa-diamond","size":7}',
        );
        // The struct's own messages are kept: a body that is not an object, an unknown key.
        yield* expectReply(
          'POST',
          '/api/quality/runs',
          {
            status: 400,
            json: {
              _tag: 'RequestInvalid',
              message: 'Invalid data: Expected object',
              issues: [{ path: [], message: 'Expected object' }],
            },
          },
          '[]',
        );
        const unknown = yield* send('POST', '/api/quality/runs', '{"benchmark":"mmlu-pro","size":200,"k":1}');
        assert.strictEqual(unknown.status, 400);
        assert.strictEqual((unknown.json as { message: string }).message, 'Invalid data: unknown key (k)');
      }),
    );

    it.effect('a run without a llama-server that serves is a 409 ServerNotReady', () =>
      expectReply(
        'POST',
        '/api/quality/runs',
        { status: 409, json: { _tag: 'ServerNotReady', message: 'llama-server is not ready' } },
        '{"benchmark":"mmlu-pro","size":200}',
      ),
    );

    it.effect('a run and its outcomes; an unknown one is a 404', () =>
      Effect.gen(function* () {
        const id = yield* stored({ status: 'done', items: ITEMS_A });
        const res = yield* send('GET', `/api/quality/runs/${id}`);
        assert.strictEqual(res.status, 200);
        const reply = yield* as(Schema.Struct({ run: QualityRun }), res.json);
        assert.deepStrictEqual([reply.run.id, reply.run.status, reply.run.counts.correct], [id, 'done', 2]);
        // No dataset on the disk here: as written, without subject.
        const listed = yield* send('GET', `/api/quality/runs/${id}/outcomes`);
        const { outcomes } = yield* as(
          Schema.Struct({
            outcomes: Schema.Array(Schema.Struct({ questionId: Schema.String, category: Schema.Null })),
          }),
          listed.json,
        );
        assert.deepStrictEqual(
          Arr.map(outcomes, (i) => i.questionId),
          ['q1', 'q2', 'q3', 'q4'],
        );
        const list = yield* send('GET', '/api/quality/runs');
        const runs = yield* as(Schema.Struct({ runs: Schema.Array(QualityRun), live: Schema.Null }), list.json);
        assert.isTrue(Arr.some(runs.runs, (run) => run.id === id));
        yield* expectReply('GET', '/api/quality/runs/99999', {
          status: 404,
          json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
        });
      }),
    );

    it.effect('a delete: 409 while the run is running, else 204 and quality-deleted', () =>
      Effect.gen(function* () {
        const client = yield* wsClient;
        const running = yield* stored({ status: 'running' });
        const preparing = yield* stored({ status: 'preparing' });
        for (const id of [running, preparing]) {
          yield* expectReply('DELETE', `/api/quality/runs/${id}`, {
            status: 409,
            json: { _tag: 'QualityRunStillRunning', message: 'This quality run is still running: cancel it first' },
          });
        }
        const done = yield* stored({ status: 'done', items: ITEMS_A });
        yield* expectReply('DELETE', `/api/quality/runs/${done}`, { status: 204 });
        const payload = yield* next(client, 'quality-deleted');
        assert.deepStrictEqual(payload, { id: done });
        yield* expectReply('DELETE', `/api/quality/runs/${done}`, {
          status: 404,
          json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
        });
      }),
    );

    it.effect('a cancel of a run that is not the current one is a 409, a resume of a complete run too', () =>
      Effect.gen(function* () {
        const done = yield* stored({ status: 'done', items: ITEMS_A });
        yield* expectReply('POST', `/api/quality/runs/${done}/cancel`, {
          status: 409,
          json: { _tag: 'QualityRunNotRunning', message: 'This quality run is not running' },
        });
        yield* expectReply('POST', '/api/quality/runs/99999/cancel', {
          status: 404,
          json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
        });
        const resumed = yield* send('POST', `/api/quality/runs/${done}/resume`);
        assert.strictEqual(resumed.status, 409);
        assert.strictEqual((resumed.json as { _tag: string })._tag, 'QualityNothingToResume');
      }),
    );

    it.effect('compare: the paired difference of compareRuns, and whether the sampling differs', () =>
      Effect.gen(function* () {
        const a = yield* stored({ status: 'done', items: ITEMS_A });
        const b = yield* stored({ status: 'done', items: ITEMS_B });
        yield* expectReply('GET', `/api/quality/compare?a=${a}&b=${b}`, {
          status: 200,
          json: { a, b, ...compareRuns(ITEMS_A, ITEMS_B), samplingDiffers: false, datasetDiffers: false },
        });
        const c = yield* stored({ status: 'done', items: ITEMS_B, sampling: { temperature: 0 } });
        /** `samplingDiffers` of the comparison of `x` and `y` is `expected`. */
        const differs = Effect.fnUntraced(function* (x: number, y: number, expected: boolean) {
          const res = yield* send('GET', `/api/quality/compare?a=${x}&b=${y}`);
          assert.strictEqual(res.status, 200);
          assert.strictEqual((res.json as { samplingDiffers: boolean }).samplingDiffers, expected, `${x} ${y}`);
        });
        yield* differs(a, c, true);
        // No setting asked: the defaults of each run's server are compared.
        const warm = (temperature: number) => ({
          default_generation_settings: { n_ctx: 4096, params: { temperature, seed: 4_294_967_295 } },
        });
        const d = yield* stored({ status: 'done', items: ITEMS_A, props: warm(0.8) });
        const e = yield* stored({ status: 'done', items: ITEMS_B, props: warm(0.2) });
        const f = yield* stored({ status: 'done', items: ITEMS_B, props: warm(0.8) });
        yield* differs(d, e, true);
        yield* differs(d, f, false);
        // A temperature asked that is the other server's default: the same sampling.
        const g = yield* stored({ status: 'done', items: ITEMS_B, sampling: { temperature: 0.8 }, props: warm(0.2) });
        yield* differs(d, g, false);
      }),
    );

    it.effect('compare: runs asked from other versions of the dataset are compared, datasetDiffers set', () =>
      Effect.gen(function* () {
        const a = yield* stored({ status: 'done', items: ITEMS_A });
        const b = yield* stored({ status: 'done', items: ITEMS_B, datasetVersion: 'test-v2' });
        yield* expectReply('GET', `/api/quality/compare?a=${a}&b=${b}`, {
          status: 200,
          json: { a, b, ...compareRuns(ITEMS_A, ITEMS_B), samplingDiffers: false, datasetDiffers: true },
        });
      }),
    );

    it.effect('compare: other benchmarks or prompts are a 409, a missing run a 404, a bad id a 400', () =>
      Effect.gen(function* () {
        const a = yield* stored({ status: 'done', items: ITEMS_A });
        const gpqa = yield* stored({ benchmark: 'gpqa-diamond', status: 'done', items: ITEMS_B });
        const older = yield* stored({ status: 'done', items: ITEMS_B, promptVersion: PROMPT_VERSION + 1 });
        for (const b of [gpqa, older]) {
          yield* expectReply('GET', `/api/quality/compare?a=${a}&b=${b}`, {
            status: 409,
            json: {
              _tag: 'QualityNotComparable',
              message: 'Runs of different benchmarks or prompts cannot be compared',
            },
          });
        }
        yield* expectReply('GET', `/api/quality/compare?a=${a}&b=99999`, {
          status: 404,
          json: { _tag: 'QualityRunNotFound', message: 'Quality run not found' },
        });
        for (const query of [`a=${a}&b=x`, `a=0&b=${a}`, `a=${a}`]) {
          const res = yield* send('GET', `/api/quality/compare?${query}`);
          assert.strictEqual(res.status, 400, query);
          assert.strictEqual((res.json as { _tag: string })._tag, 'RequestInvalid', query);
        }
      }),
    );

    it.effect('the estimate without a llama-server: the requests and the default tokens, no duration', () =>
      Effect.gen(function* () {
        yield* expectReply('GET', '/api/quality/estimate?benchmark=mmlu-pro&size=200&samples=2', {
          status: 200,
          json: { requests: 400, tokensPerAnswer: 1500, tokensPerSecond: null, seconds: null },
        });
        yield* expectReply('GET', '/api/quality/estimate?benchmark=mmlu-pro&size=200', {
          status: 200,
          json: { requests: 200, tokensPerAnswer: 1500, tokensPerSecond: null, seconds: null },
        });
        for (const query of [
          'benchmark=nope&size=200',
          'benchmark=mmlu-pro&size=0',
          'benchmark=mmlu-pro&size=200&samples=3',
        ]) {
          const res = yield* send('GET', `/api/quality/estimate?${query}`);
          assert.strictEqual(res.status, 400, query);
        }
      }),
    );
  });

  layer(
    Layer.mergeAll(
      QualityHandlers.pipe(
        Layer.provide(QualityDatasets.layerFixed([SUBJECTS, GPQA_VIEW])),
        Layer.provideMerge(ServicesTest),
      ),
      HttpServer.layerServices,
    ),
  )('outcomes and questions', (it) => {
    const makeClient = HttpApiTest.groups(Api, ['quality']);

    it.effect('a run is read without its items', () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const id = yield* stored({ status: 'done', items: ITEMS_A });
        const reply = yield* client.quality.get({ params: { id } });
        assert.deepStrictEqual(Rec.keys(reply), ['run']);
        assert.strictEqual(reply.run.id, id);
      }),
    );

    it.effect("outcomes: no content, the subject, in the dataset's order", () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const id = yield* stored({ status: 'done', items: ITEMS_A });
        const { outcomes } = yield* client.quality.outcomes({ params: { id } });
        assert.deepStrictEqual(
          Arr.map(outcomes, (o) => [o.questionId, o.category, o.status]),
          [
            ['q2', 'law', 'wrong'],
            ['q1', 'physics', 'correct'],
            ['q4', 'history', 'wrong'],
            ['q3', 'math', 'correct'],
          ],
        );
        assert.isTrue(Arr.every(outcomes, (o) => !('content' in o)));
        assert.deepStrictEqual(
          Option.map(Arr.head(outcomes), (o) => [o.extracted, o.expected, o.tokens, o.durationMs]),
          Option.some(['B', 'A', 10, 100]),
        );
      }),
    );

    it.effect(
      'a run whose dataset version is not on the disk: outcomes without subject, a question view without question',
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const id = yield* stored({ status: 'done', items: ITEMS_A, datasetVersion: 'gone' });
          const { outcomes } = yield* client.quality.outcomes({ params: { id } });
          assert.deepStrictEqual(
            Arr.map(outcomes, (o) => [o.questionId, o.category]),
            [
              ['q1', null],
              ['q2', null],
              ['q3', null],
              ['q4', null],
            ],
          );
          const view = yield* client.quality.question({ params: { id, questionId: 'q1' } });
          assert.isNull(view.question);
          assert.deepStrictEqual(
            Arr.map(view.samples, (sample) => sample.content),
            ['Answer: A'],
          );
        }),
    );

    it.effect(
      'the question view: the text, the choices as asked, the expected letter and every sample with its reply',
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const second = { ...item('q1', 'wrong'), sample: 1, content: 'Hmm.\nAnswer: B' };
          const id = yield* stored({ status: 'done', items: [...ITEMS_A, second] });
          const view = yield* client.quality.question({ params: { id, questionId: 'q1' } });
          assert.deepStrictEqual(view.question, {
            text: 'Invented question q1: which colour is the ring of planet Quux?',
            choices: ['ochre', 'lilac', 'cyan', 'umber'],
            letters: 'ABCD',
            expected: 'A',
            category: 'physics',
          });
          assert.deepStrictEqual(
            Arr.map(view.samples, (sample) => [sample.sample, sample.status, sample.content]),
            [
              [0, 'correct', 'Answer: A'],
              [1, 'wrong', 'Hmm.\nAnswer: B'],
            ],
          );
        }),
    );

    it.effect('a GPQA question view shows the choices in the shuffled order of its prompt', () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const asked = mcqPrompt(GPQA_QUESTION, true);
        const id = yield* stored({
          benchmark: 'gpqa-diamond',
          status: 'done',
          items: [{ ...item('recZZZ', 'correct'), expected: asked.expected, extracted: asked.expected }],
        });
        const view = yield* client.quality.question({ params: { id, questionId: 'recZZZ' } });
        const shown = shuffledChoices(GPQA_QUESTION.id, GPQA_QUESTION.choices);
        assert.deepStrictEqual(
          Option.map(Option.fromNullishOr(view.question), (q) => [q.choices, q.expected, q.letters]),
          Option.some([shown.choices, asked.expected, 'ABCD']),
        );
        // The prompt lists them in that order.
        assert.isTrue(Str.includes(`A) ${shown.choices[0]}`)(asked.prompt));
      }),
    );
  });

  layer(Layer.mergeAll(QualityHandlers.pipe(Layer.provideMerge(ServicesTest)), HttpServer.layerServices))(
    'typed client',
    (it) => {
      const makeClient = HttpApiTest.groups(Api, ['quality']);

      it.effect('the runs, a comparison and an estimate decode', () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const a = yield* stored({ status: 'done', items: ITEMS_A });
          const b = yield* stored({ status: 'done', items: ITEMS_B });
          const { runs, live } = yield* client.quality.runs();
          assert.deepStrictEqual(
            Arr.map(runs, (run) => run.id),
            [b, a],
          );
          assert.isNull(live);
          const comparison = yield* client.quality.compare({ query: { a, b } });
          assert.deepStrictEqual(comparison, {
            a,
            b,
            ...compareRuns(ITEMS_A, ITEMS_B),
            samplingDiffers: false,
            datasetDiffers: false,
          });
          const estimate = yield* client.quality.estimate({ query: { benchmark: 'gpqa-diamond', size: 50 } });
          assert.deepStrictEqual(estimate, {
            requests: 50,
            tokensPerAnswer: 1500,
            tokensPerSecond: null,
            seconds: null,
          });
        }),
      );

      it.effect('a size the benchmark does not offer never leaves the client', () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const refused = yield* Effect.flip(client.quality.start({ payload: { benchmark: 'gpqa-diamond', size: 7 } }));
          assert.include(String(refused), 'size must be one of 50, 100, 198');
        }),
      );
    },
  );
});

/** The llama-server of the runs over HTTP. */
class Llama extends Context.Service<Llama, QualityStub>()('@llama-webui/app/server/quality/http.test/Llama') {}

/** Invented questions, the right answer A for each. */
const questions = (prefix: string, count: number): ReadonlyArray<McqQuestion> =>
  Arr.makeBy(count, (i) => ({
    id: `${prefix}${i + 1}`,
    question: `Invented question ${prefix}${i + 1}: which colour is the moon of planet Quux${i + 1}?`,
    choices: ['ochre', 'lilac', 'cyan', 'umber'],
    answer: 0,
    category: 'invented',
  }));

const MMLU: Dataset = { benchmark: 'mmlu-pro', version: 'test-v1', questions: questions('m', 6) };
/** GPQA's questions get slow replies: a run of them stays running until it is cancelled. */
const GPQA: Dataset = { benchmark: 'gpqa-diamond', version: 'test-v1', questions: questions('slow', 3) };

const PROPS = {
  model_path: '/m.gguf',
  build_info: 'b1-test',
  total_slots: 2,
  default_generation_settings: { n_ctx: 4096, params: { temperature: 0.8 } },
};

/** The prompt of a chat request's body. */
const promptOf = (body: unknown): string =>
  (body as { messages: ReadonlyArray<{ content: string }> }).messages[0]?.content ?? '';

const reply = (body: unknown): QualityReply => ({
  content: 'The moon is ochre.\nAnswer: A',
  finishReason: 'stop',
  tokens: 7,
  delayMs: Str.includes('Invented question slow')(promptOf(body)) ? 60_000 : 10,
});

/** The stub's port taken by the supervisor of the app: what a llama-server started by hand is to it. */
const External = Layer.effectDiscard(
  Effect.gen(function* () {
    const llama = yield* Llama;
    const supervisor = yield* Supervisor;
    const detected = yield* supervisor.detectExternal(llama.port);
    if (!detected) return yield* Effect.die('the stub was not taken for an external llama-server');
  }),
);

/** The supervisor of the app, its state a ready managed server at the stub's port (the one the runs and the estimate ask). */
const Managed = Layer.effect(
  Supervisor,
  Effect.gen(function* () {
    const llama = yield* Llama;
    const supervisor = yield* Supervisor;
    const profiles = yield* ProfilesRepo;
    const at = { host: '127.0.0.1', port: llama.port };
    const profile = yield* profiles.create({ name: 'A', model: '/m.gguf', ...at, args: [], env: {} });
    const ready = { kind: 'ready', profile: 'A', profileId: profile.id, pid: 1, ...at, since: 1 } as const;
    return Supervisor.of({ ...supervisor, state: Effect.succeed(ready) });
  }),
);

/** The app on `server` (which answers as the stub), with a runner on the invented datasets in place of its own. */
const servedOn = <A, E, R>(server: Layer.Layer<A, E, R>) =>
  Layer.merge(ApiRoutes, WsHub.route).pipe(
    serve,
    Layer.provideMerge(
      QualityRunner.layerWith({ itemTimeout: '30 seconds', liveThrottle: '0 millis' }).pipe(
        // Merged: the routes see these datasets too (both cached).
        Layer.provideMerge(QualityDatasets.layerFixed([MMLU, GPQA])),
      ),
    ),
    Layer.provideMerge(server),
    Layer.provideMerge(Layer.effect(Llama, qualityStub({ props: PROPS, reply }))),
    Layer.provideMerge(ServicesTest),
    Layer.provideMerge(ServerTest),
    Layer.provideMerge(noToken),
  );

/** The run of `id` over HTTP, once `ok` holds (every 20 ms, 10 s at most). */
const runWhen = (id: number, ok: (run: QualityRun) => boolean) =>
  send('GET', `/api/quality/runs/${id}`).pipe(
    Effect.flatMap((res) => as(Schema.Struct({ run: QualityRun }), res.json)),
    Effect.map(({ run }) => run),
    Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: ok }),
    Effect.timeout('10 seconds'),
    Effect.orDie,
  );

layer(servedOn(Managed), { excludeTestServices: true })('QualityApi on a llama-server', (it) => {
  it.effect('a dataset on the disk is cached, gated or not, a token or none', () =>
    Effect.gen(function* () {
      const res = yield* send('GET', '/api/quality/benchmarks');
      assert.strictEqual(res.status, 200);
      const entries = res.json as ReadonlyArray<{ id: string; dataset: string }>;
      assert.deepStrictEqual(
        Arr.map(entries, (entry) => [entry.id, entry.dataset]),
        [
          ['gpqa-diamond', 'cached'],
          ['mmlu-pro', 'cached'],
        ],
      );
    }),
  );

  it.effect('a run is accepted 202 preparing, then ends done with its items', () =>
    Effect.gen(function* () {
      const started = yield* send('POST', '/api/quality/runs', '{"benchmark":"mmlu-pro","size":200}');
      assert.strictEqual(started.status, 202);
      const run = yield* as(QualityRun, started.json);
      assert.deepStrictEqual([run.status, run.benchmark, run.size, run.concurrency], ['preparing', 'mmlu-pro', 200, 2]);
      const done = yield* runWhen(run.id, (r) => r.status === 'done');
      assert.deepStrictEqual([done.counts.total, done.counts.done, done.counts.correct], [6, 6, 6]);
      const res = yield* send('GET', `/api/quality/runs/${run.id}/outcomes`);
      const { outcomes: items } = yield* as(
        Schema.Struct({ outcomes: Schema.Array(Schema.Struct({ status: Schema.String, durationMs: Schema.Int })) }),
        res.json,
      );
      assert.strictEqual(items.length, 6);
      // The estimate on this server reads the run: 7 tokens per answer, its 42 tokens over its active time (the
      // durations of its answers, two at a time).
      const activeMs = Arr.reduce(items, 0, (sum, i) => (i.status === 'error' ? sum : sum + i.durationMs));
      const tokensPerSecond = done.tokens / (activeMs / done.concurrency / 1000);
      assert.strictEqual(done.tokens, 42);
      yield* expectReply('GET', '/api/quality/estimate?benchmark=mmlu-pro&size=200', {
        status: 200,
        json: { requests: 200, tokensPerAnswer: 7, tokensPerSecond, seconds: Math.round((200 * 7) / tokensPerSecond) },
      });
    }),
  );

  it.effect('a running run: a second start, its delete are 409; once cancelled, it is deleted', () =>
    Effect.gen(function* () {
      const client = yield* wsClient;
      const started = yield* send('POST', '/api/quality/runs', '{"benchmark":"gpqa-diamond","size":50}');
      assert.strictEqual(started.status, 202);
      const run = yield* as(QualityRun, started.json);
      yield* runWhen(run.id, (r) => r.status === 'running');
      const listed = yield* send('GET', '/api/quality/runs');
      assert.strictEqual((listed.json as { live: { runId: number } | null }).live?.runId, run.id);
      yield* expectReply(
        'POST',
        '/api/quality/runs',
        { status: 409, json: { _tag: 'QualityRunning', message: 'A quality benchmark is running' } },
        '{"benchmark":"mmlu-pro","size":200}',
      );
      yield* expectReply('DELETE', `/api/quality/runs/${run.id}`, {
        status: 409,
        json: { _tag: 'QualityRunStillRunning', message: 'This quality run is still running: cancel it first' },
      });
      yield* expectReply('POST', `/api/quality/runs/${run.id}/cancel`, { status: 204 });
      const cancelled = yield* runWhen(run.id, (r) => r.status === 'cancelled');
      assert.strictEqual(cancelled.status, 'cancelled');
      yield* expectReply('DELETE', `/api/quality/runs/${run.id}`, { status: 204 });
      const payload = yield* next(client, 'quality-deleted');
      assert.deepStrictEqual(payload, { id: run.id });
    }),
  );
});

layer(servedOn(External), { excludeTestServices: true })('QualityApi on an external llama-server', (it) => {
  it.effect('a start is a 409 ExternalServerRunning, and the estimate has no server to read', () =>
    Effect.gen(function* () {
      const { port, bodies } = yield* Llama;
      yield* expectReply(
        'POST',
        '/api/quality/runs',
        {
          status: 409,
          json: {
            _tag: 'ExternalServerRunning',
            message: `An external llama-server is running on port ${port}: stop it first`,
          },
        },
        '{"benchmark":"mmlu-pro","size":200}',
      );
      const listed = yield* send('GET', '/api/quality/runs');
      assert.deepStrictEqual(listed.json, { runs: [], live: null });
      const estimate = yield* send('GET', '/api/quality/estimate?benchmark=mmlu-pro&size=200');
      assert.deepInclude(estimate.json as object, { requests: 200, tokensPerSecond: null, seconds: null });
      assert.strictEqual(bodies().length, 0);
    }),
  );
});
