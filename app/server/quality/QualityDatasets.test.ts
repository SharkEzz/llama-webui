import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, describe, it, layer } from '@effect/vitest';
import { DatasetInvalid, HfGated, type QualityBenchmark } from '@llama-webui/shared';
import {
  Array as Arr,
  Clock,
  ConfigProvider,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Schema,
  String as Str,
} from 'effect';
import { AppConfig } from '../config/AppConfig.ts';
import { HfHttp } from '../hf/HfHttp.ts';
import { httpStub, type Stub } from '../testing/llama.ts';
import {
  type Handler,
  jsonReply,
  later,
  offsetOf,
  rowsHandler,
  rowsReply,
  type Seen,
  seenOf,
} from '../testing/quality.ts';
import { fixedOrder } from './order.ts';
import {
  Dataset,
  GPQA_REVISION,
  type McqQuestion,
  nextDelay,
  QualityDatasets,
  retryAfterOf,
} from './QualityDatasets.ts';

const GPQA_PATH = `/datasets/Idavidrein/gpqa/resolve/${GPQA_REVISION}/gpqa_diamond.csv`;
const NOWHERE = '/nonexistent/lw-quality-datasets';

/** An invented GPQA file (no real question): the columns of the real one, in their order, and three rows. */
const GPQA_CSV = Arr.join(
  [
    'Record ID,Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3,High-level domain,Subdomain',
    'recAAA,"How many moons, in the invented system of Zork, circle the planet ""Quux""?",Seven,Three,Nine,"Twelve',
    'or more",Invented science,Fictional astronomy',
    'recBBB,What colour is the made-up metal florinium?,Teal,Red,Black,White,Invented science,Fictional chemistry',
    'recCCC,Which gate opens the made-up engine?,NAND,XOR,NOR,AND,Invented engineering,Fictional computing',
    '',
  ],
  '\r\n',
);

const GPQA_IDS = ['recAAA', 'recBBB', 'recCCC'];

const csvOf = (header: string, ...rows: ReadonlyArray<string>): string => Arr.join([header, ...rows, ''], '\n');
const HEADER =
  'Record ID,Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3,High-level domain';

interface Env {
  readonly hub: Stub;
  readonly rows: Stub;
  readonly dataDir: string;
  readonly retryDelays?: ReadonlyArray<Duration.Input>;
  readonly pageTimeout?: Duration.Input;
  readonly pageInterval?: Duration.Input;
  readonly env?: Record<string, string>;
}

/** The service on the fake Hub and the fake rows endpoint, its data folder `dataDir`, the token `hf_secret`. */
const datasetsOn = (options: Env) =>
  Layer.build(
    QualityDatasets.layerWith({
      rowsEndpoint: options.rows.url,
      pageTimeout: options.pageTimeout ?? '5 seconds',
      pageInterval: options.pageInterval ?? 0,
      retryDelays: options.retryDelays ?? ['1 millis', '1 millis'],
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          HfHttp.layer,
          Layer.succeed(AppConfig, {
            host: '127.0.0.1',
            port: 1,
            dataDir: options.dataDir,
            dev: false,
            devToolsUrl: '',
          }),
        ),
      ),
    ),
  ).pipe(
    Effect.map(Context.get(QualityDatasets)),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({
        env: {
          HOME: NOWHERE,
          HF_TOKEN_PATH: `${NOWHERE}/token`,
          HF_ENDPOINT: options.hub.url,
          HF_TOKEN: 'hf_secret',
          ...options.env,
        },
      }),
    ),
  );

const cacheDir = Effect.fnUntraced(function* (dataDir: string, benchmark: QualityBenchmark) {
  const path = yield* Path.Path;
  return path.join(dataDir, 'quality', benchmark);
});

/** The names of the files of a benchmark's cache folder (none when there is no folder). */
const cacheFiles = Effect.fnUntraced(function* (dataDir: string, benchmark: QualityBenchmark) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* cacheDir(dataDir, benchmark);
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  return Arr.sort(names, Order.String);
});

const temp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: 'lw-quality-' });
});

/** The stubs of a test, with `hubHandler` as the Hub and `rowsHandler` as the datasets server. */
const stubs = Effect.fnUntraced(function* (hubHandler: Handler, rows: Handler = (_, res) => res.writeHead(404).end()) {
  const hub = yield* httpStub(hubHandler);
  const rowsStub = yield* httpStub(rows);
  return { hub, rows: rowsStub };
});

const csvReply = (res: Parameters<Handler>[1], csv: string) =>
  res.writeHead(200, { 'content-type': 'text/csv' }).end(csv);

/** The question `id` of `dataset`. */
const questionOf = (dataset: Dataset, id: string) =>
  Effect.fromOption(Arr.findFirst(dataset.questions, (q) => q.id === id));

/** Checks the files of a benchmark's cache folder. */
const hasFiles = (dataDir: string, benchmark: QualityBenchmark, expected: ReadonlyArray<string>) =>
  Effect.map(cacheFiles(dataDir, benchmark), (files) => assert.deepStrictEqual(files, expected));

/** Checks what `cached` says of a benchmark. */
const isCached = (datasets: QualityDatasets['Service'], benchmark: QualityBenchmark, expected: boolean) =>
  Effect.map(datasets.cached(benchmark), (cached) => assert.strictEqual(cached, expected));

const failsWith = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect);

/** The MMLU-Pro pages of a download that stopped, as `rows.part` keeps them. */
const PartialJson = Schema.fromJsonString(
  Schema.Struct({ num_rows_total: Schema.Int, questions: Schema.Array(Schema.Unknown) }),
);

/** Writes `rows.part` with `count` invented questions out of `total`. */
const seedPartial = Effect.fnUntraced(function* (dataDir: string, total: number, count: number) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* cacheDir(dataDir, 'mmlu-pro');
  yield* fs.makeDirectory(dir, { recursive: true });
  const questions = Arr.makeBy(count, (i): McqQuestion => ({
    id: `seeded-${i}`,
    question: 'Invented?',
    choices: ['x', 'y'],
    answer: 0,
    category: null,
  }));
  const text = yield* Schema.encodeEffect(PartialJson)({ num_rows_total: total, questions });
  yield* fs.writeFileString(`${dir}/rows.part`, text);
});

/** The milliseconds `effect` takes, on the real clock. */
const timed = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const start = yield* Clock.currentTimeMillis;
  const value = yield* effect;
  const end = yield* Clock.currentTimeMillis;
  return { value, ms: end - start };
});

describe('Retry-After', () => {
  const now = DateTime.makeUnsafe('2026-01-01T00:00:00Z');

  it('is seconds or an HTTP date, a past date is no wait, anything else is ignored', () => {
    const millis = (header: string | undefined) => Option.map(retryAfterOf(header, now), Duration.toMillis);
    assert.deepStrictEqual(millis('7'), Option.some(7_000));
    assert.deepStrictEqual(millis(' 0 '), Option.some(0));
    assert.deepStrictEqual(millis('Thu, 01 Jan 2026 00:00:30 GMT'), Option.some(30_000));
    assert.deepStrictEqual(millis('Wed, 31 Dec 2025 23:00:00 GMT'), Option.some(0));
    assert.deepStrictEqual(millis('soon'), Option.none());
    assert.deepStrictEqual(millis(''), Option.none());
    assert.deepStrictEqual(millis(undefined), Option.none());
  });

  it('waits the longer of the schedule and the header, the header capped at 120 s', () => {
    const wait = (scheduled: number, asked: Option.Option<number>) =>
      Duration.millis(scheduled).pipe(nextDelay(Option.map(asked, Duration.millis)), Duration.toMillis);
    assert.strictEqual(wait(2_000, Option.none()), 2_000);
    assert.strictEqual(wait(2_000, Option.some(1_000)), 2_000);
    assert.strictEqual(wait(2_000, Option.some(30_000)), 30_000);
    assert.strictEqual(wait(2_000, Option.some(600_000)), 120_000);
  });
});

/** An invented MMLU-Pro dataset at `version`, written in the cache folder of `dataDir` as `load` writes one. */
const writeDataset = Effect.fnUntraced(function* (dataDir: string, version: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* cacheDir(dataDir, 'mmlu-pro');
  const dataset: Dataset = {
    benchmark: 'mmlu-pro',
    version,
    questions: [
      { id: '7', question: 'Invented: how many legs has a Zorb?', choices: ['2', '4'], answer: 1, category: 'zoology' },
    ],
  };
  yield* fs.makeDirectory(dir, { recursive: true });
  const file = path.join(dir, `${version}.json`);
  const text = yield* Schema.encodeEffect(Schema.fromJsonString(Dataset))(dataset);
  yield* fs.writeFileString(file, text);
  return { dataset, file };
});

layer(NodeServices.layer, { excludeTestServices: true })('QualityDatasets', (it) => {
  it.effect('atVersion reads the file of that version', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end());
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const { dataset } = yield* writeDataset(dataDir, 'v-test');
        const read = yield* datasets.atVersion('mmlu-pro', 'v-test');
        assert.deepStrictEqual(read, Option.some(dataset));
      }),
    ),
  );

  it.effect('atVersion of a version not on the disk is None, without a request', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (req, res) => {
            seen.push(seenOf(req));
            res.writeHead(500).end();
          },
          (req, res) => {
            seen.push(seenOf(req));
            res.writeHead(500).end();
          },
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        yield* writeDataset(dataDir, 'v-other');
        const gone = yield* datasets.atVersion('mmlu-pro', 'v-gone');
        const gpqa = yield* datasets.atVersion('gpqa-diamond', GPQA_REVISION);
        assert.isTrue(Option.isNone(gone));
        assert.isTrue(Option.isNone(gpqa));
        assert.deepStrictEqual(seen, []);
      }),
    ),
  );

  it.effect('atVersion of an invalid file is None', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const fs = yield* FileSystem.FileSystem;
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end());
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const { file } = yield* writeDataset(dataDir, 'v-bad');
        yield* fs.writeFileString(file, '{"not":"a dataset"}');
        const bad = yield* datasets.atVersion('mmlu-pro', 'v-bad');
        assert.isTrue(Option.isNone(bad));
      }),
    ),
  );

  it.effect('a second atVersion does not read the file again', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const fs = yield* FileSystem.FileSystem;
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end());
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const { dataset, file } = yield* writeDataset(dataDir, 'v-kept');
        yield* datasets.atVersion('mmlu-pro', 'v-kept');
        yield* fs.remove(file);
        const again = yield* datasets.atVersion('mmlu-pro', 'v-kept');
        assert.deepStrictEqual(again, Option.some(dataset));
      }),
    ),
  );

  it.effect(
    'two versions of a benchmark read in turn are both kept: a comparison across them reads neither again',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dataDir = yield* temp;
          const fs = yield* FileSystem.FileSystem;
          const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end());
          const datasets = yield* datasetsOn({ hub, rows, dataDir });
          const older = yield* writeDataset(dataDir, 'v-old');
          const newer = yield* writeDataset(dataDir, 'v-new');
          yield* datasets.atVersion('mmlu-pro', 'v-old');
          yield* datasets.atVersion('mmlu-pro', 'v-new');
          yield* fs.remove(older.file);
          yield* fs.remove(newer.file);
          const old = yield* datasets.atVersion('mmlu-pro', 'v-old');
          const current = yield* datasets.atVersion('mmlu-pro', 'v-new');
          assert.deepStrictEqual(old, Option.some(older.dataset));
          assert.deepStrictEqual(current, Option.some(newer.dataset));
        }),
      ),
  );

  it.effect('GPQA: one GET at the pinned revision with the token, normalised, in fixed order, cached', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((req, res) => {
          seen.push(seenOf(req));
          if (req.url === GPQA_PATH) csvReply(res, GPQA_CSV);
          else res.writeHead(404).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        yield* isCached(datasets, 'gpqa-diamond', false);
        const dataset = yield* datasets.load('gpqa-diamond');
        assert.deepStrictEqual(seen, [{ url: GPQA_PATH, authorization: 'Bearer hf_secret' }]);
        assert.strictEqual(dataset.benchmark, 'gpqa-diamond');
        assert.strictEqual(dataset.version, GPQA_REVISION);
        assert.deepStrictEqual(
          Arr.map(dataset.questions, (q) => q.id),
          Arr.map(
            fixedOrder(GPQA_IDS, (id) => id),
            (id) => id,
          ),
        );
        const first = yield* questionOf(dataset, 'recAAA');
        assert.deepStrictEqual(first, {
          id: 'recAAA',
          question: 'How many moons, in the invented system of Zork, circle the planet "Quux"?',
          choices: ['Seven', 'Three', 'Nine', 'Twelve\r\nor more'],
          answer: 0,
          category: 'Invented science',
        });
        yield* hasFiles(dataDir, 'gpqa-diamond', [`${GPQA_REVISION}.json`]);
        yield* isCached(datasets, 'gpqa-diamond', true);
        // The second load is the cache's: no other request.
        const again = yield* datasets.load('gpqa-diamond');
        assert.deepStrictEqual(again, dataset);
        assert.strictEqual(seen.length, 1);
      }),
    ),
  );

  it.effect('GPQA: the token follows a redirect on the endpoint only, never to another origin', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const cdnSeen: Array<Seen> = [];
        const cdn = yield* httpStub((req, res) => {
          cdnSeen.push(seenOf(req));
          csvReply(res, GPQA_CSV);
        });
        const hubSeen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((req, res) => {
          hubSeen.push(seenOf(req));
          res.writeHead(302, { location: `${cdn.url}/blob/gpqa.csv` }).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const dataset = yield* datasets.load('gpqa-diamond');
        assert.strictEqual(dataset.questions.length, 3);
        assert.deepStrictEqual(hubSeen, [{ url: GPQA_PATH, authorization: 'Bearer hf_secret' }]);
        assert.deepStrictEqual(cdnSeen, [{ url: '/blob/gpqa.csv', authorization: undefined }]);
      }),
    ),
  );

  it.effect('GPQA: more than 6 redirects is HfUnreachable', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs((_, res) => {
          res.writeHead(302, { location: '/again' }).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const error = yield* failsWith(datasets.load('gpqa-diamond'));
        assert.strictEqual(error._tag, 'HfUnreachable');
        assert.strictEqual(hub.requests(), 7);
        yield* hasFiles(dataDir, 'gpqa-diamond', []);
      }),
    ),
  );

  it.effect('GPQA: a gated answer is HfGated, and nothing is cached', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs((_, res) => {
          res.writeHead(403, { 'x-error-code': 'GatedRepo' }).end('gated');
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const error = yield* failsWith(datasets.load('gpqa-diamond'));
        assert.instanceOf(error, HfGated);
        assert.strictEqual(error.message, 'Idavidrein/gpqa is gated: accept its license on Hugging Face');
        yield* isCached(datasets, 'gpqa-diamond', false);
        yield* hasFiles(dataDir, 'gpqa-diamond', []);
      }),
    ),
  );

  it.effect('GPQA: without a token the gated message says where to set one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((req, res) => {
          seen.push(seenOf(req));
          res.writeHead(401, { 'x-error-code': 'GatedRepo' }).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir, env: { HF_TOKEN: '' } });
        const error = yield* failsWith(datasets.load('gpqa-diamond'));
        assert.strictEqual(error._tag, 'HfGated');
        assert.isTrue(Str.includes(error.message, 'HF_TOKEN'));
        assert.deepStrictEqual(seen, [{ url: GPQA_PATH, authorization: undefined }]);
      }),
    ),
  );

  it.effect('GPQA: a file that does not normalise is DatasetInvalid, and nothing is cached', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const bodies = [
          // A column is missing.
          csvOf('Record ID,Question,Correct Answer', 'r1,q,a'),
          // The same id twice.
          csvOf(HEADER, 'r1,q1,a,b,c,d,Dom', 'r1,q2,a,b,c,d,Dom'),
          // A row too short.
          csvOf(HEADER, 'r1,q1,a,b'),
          // An empty question.
          csvOf(HEADER, 'r1,,a,b,c,d,Dom'),
          // A quote left open: the file is cut short.
          csvOf(HEADER, 'r1,"q1,a,b,c,d,Dom'),
          // No question at all.
          csvOf(HEADER),
        ];
        for (const body of bodies) {
          const { hub, rows } = yield* stubs((_, res) => csvReply(res, body));
          const datasets = yield* datasetsOn({ hub, rows, dataDir });
          const error = yield* failsWith(datasets.load('gpqa-diamond'));
          assert.instanceOf(error, DatasetInvalid);
        }
        yield* hasFiles(dataDir, 'gpqa-diamond', []);
      }),
    ),
  );

  it.effect('MMLU-Pro: 3 pages of 100, no token, normalised, in fixed order, cached under a content hash', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end(), rowsHandler(seen));
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const dataset = yield* datasets.load('mmlu-pro');
        assert.deepStrictEqual(
          Arr.map(seen, (s) => s.url),
          Arr.map(
            [0, 100, 200],
            (offset) => `/rows?dataset=TIGER-Lab%2FMMLU-Pro&config=default&split=test&offset=${offset}&length=100`,
          ),
        );
        assert.isTrue(Arr.every(seen, (s) => s.authorization === undefined));
        assert.strictEqual(hub.requests(), 0);
        assert.strictEqual(dataset.benchmark, 'mmlu-pro');
        assert.match(dataset.version, /^fnv1a-[0-9a-f]{8}$/);
        assert.strictEqual(dataset.questions.length, 300);
        assert.deepStrictEqual(
          Arr.map(dataset.questions, (q) => q.id),
          Arr.map(
            fixedOrder(
              Arr.makeBy(300, (i) => String(1000 + i)),
              (id) => id,
            ),
            (id) => id,
          ),
        );
        const plain = yield* questionOf(dataset, '1001');
        assert.deepStrictEqual(plain, {
          id: '1001',
          question: 'Invented question 1?',
          choices: ['opt a', 'opt b', 'opt c', 'opt d'],
          answer: 3,
          category: 'invented b',
        });
        // `N/A` filler dropped; the answer re-indexed.
        const filled = yield* questionOf(dataset, '1003');
        assert.deepStrictEqual(filled.choices, ['opt a', 'opt c', 'opt d']);
        assert.strictEqual(filled.answer, 2);
        yield* hasFiles(dataDir, 'mmlu-pro', [`${dataset.version}.json`]);
        yield* isCached(datasets, 'mmlu-pro', true);
      }),
    ),
  );

  it.effect('MMLU-Pro: an option equal to N/A is kept when it is the answer', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => {
            const row = {
              row_idx: 0,
              row: {
                question_id: 7,
                question: 'Invented?',
                options: ['N/A', 'one', 'N/A', 'two'],
                answer: 'C',
                answer_index: 2,
                category: 'invented',
              },
            };
            rowsReply(res, [row], 1);
          },
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const dataset = yield* datasets.load('mmlu-pro');
        assert.deepStrictEqual(dataset.questions, [
          { id: '7', question: 'Invented?', choices: ['one', 'N/A', 'two'], answer: 1, category: 'invented' },
        ]);
      }),
    ),
  );

  it.effect(
    'MMLU-Pro: a 500 on page 2 every time is HfUnreachable, page 1 kept in rows.part (not a cache), the next load goes on from page 2',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dataDir = yield* temp;
          const seen: Array<Seen> = [];
          const { hub, rows } = yield* stubs(
            (_, res) => res.writeHead(500).end(),
            rowsHandler(seen, (offset) => (offset === 100 ? 500 : undefined)),
          );
          const datasets = yield* datasetsOn({ hub, rows, dataDir, retryDelays: ['1 millis', '1 millis'] });
          const error = yield* failsWith(datasets.load('mmlu-pro'));
          assert.strictEqual(error._tag, 'HfUnreachable');
          // Page 1 once, page 2 three times (the first attempt and the two retries).
          assert.deepStrictEqual(
            Arr.map(seen, (s) => offsetOf(s.url)),
            [0, 100, 100, 100],
          );
          yield* hasFiles(dataDir, 'mmlu-pro', ['rows.part']);
          yield* isCached(datasets, 'mmlu-pro', false);
          yield* failsWith(datasets.load('mmlu-pro'));
          assert.deepStrictEqual(
            Arr.map(seen, (s) => offsetOf(s.url)),
            [0, 100, 100, 100, 100, 100, 100],
          );
        }),
      ),
  );

  it.effect('MMLU-Pro: a load that failed after 2 pages, then another: only the rest is asked, rows.part removed', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        let broken = true;
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, (offset) => (broken && offset === 200 ? 503 : undefined), 400),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, retryDelays: ['1 millis'] });
        yield* failsWith(datasets.load('mmlu-pro'));
        yield* hasFiles(dataDir, 'mmlu-pro', ['rows.part']);
        broken = false;
        seen.length = 0;
        const dataset = yield* datasets.load('mmlu-pro');
        assert.deepStrictEqual(
          Arr.map(seen, (s) => offsetOf(s.url)),
          [200, 300],
        );
        assert.strictEqual(dataset.questions.length, 400);
        yield* hasFiles(dataDir, 'mmlu-pro', [`${dataset.version}.json`]);
        // The same dataset as a download in one go.
        const freshDir = yield* temp;
        const fresh = yield* datasetsOn({ hub, rows, dataDir: freshDir });
        const inOneGo = yield* fresh.load('mmlu-pro');
        assert.deepStrictEqual(inOneGo, dataset);
      }),
    ),
  );

  it.effect('MMLU-Pro: rows.part is written every 20 pages on the way, and removed once the dataset is written', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const serve = rowsHandler(seen, () => undefined, 2_500);
        // The pages at 1000 (the 11th) and 2100 (the 22nd) wait for the test.
        const held: Array<() => void> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (req, res) => {
            const offset = offsetOf(req.url ?? '');
            if (offset === 1_000 || offset === 2_100) held.push(() => serve(req, res));
            else serve(req, res);
          },
        );
        const heldCount = (n: number): Effect.Effect<void> =>
          held.length >= n
            ? Effect.void
            : Effect.sleep('5 millis').pipe(Effect.andThen(Effect.suspend(() => heldCount(n))));
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const loading = yield* Effect.forkScoped(datasets.load('mmlu-pro'));
        yield* heldCount(1);
        // Ten pages in: nothing written yet.
        yield* hasFiles(dataDir, 'mmlu-pro', []);
        held[0]?.();
        yield* heldCount(2);
        const dir = yield* cacheDir(dataDir, 'mmlu-pro');
        const text = yield* fs.readFileString(`${dir}/rows.part`);
        const partial = yield* Schema.decodeEffect(PartialJson)(text);
        assert.strictEqual(partial.num_rows_total, 2_500);
        assert.strictEqual(partial.questions.length, 2_000);
        held[1]?.();
        const dataset = yield* Fiber.join(loading);
        assert.strictEqual(dataset.questions.length, 2_500);
        yield* hasFiles(dataDir, 'mmlu-pro', [`${dataset.version}.json`]);
      }),
    ),
  );

  it.effect('MMLU-Pro: a load interrupted between two pages keeps the rows received in rows.part', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end(), rowsHandler(seen));
        const datasets = yield* datasetsOn({ hub, rows, dataDir, pageInterval: '10 seconds' });
        const loading = yield* Effect.forkScoped(datasets.load('mmlu-pro'));
        const firstPage = (): Effect.Effect<void> =>
          seen.length >= 1 ? Effect.void : Effect.sleep('5 millis').pipe(Effect.andThen(Effect.suspend(firstPage)));
        yield* firstPage();
        // The first page answered: the load sleeps before the second one; interrupting it keeps page 1.
        yield* Effect.sleep('100 millis');
        yield* Fiber.interrupt(loading);
        yield* hasFiles(dataDir, 'mmlu-pro', ['rows.part']);
        const resumed = yield* datasetsOn({ hub, rows, dataDir });
        seen.length = 0;
        const dataset = yield* resumed.load('mmlu-pro');
        assert.strictEqual(dataset.questions.length, 300);
        assert.deepStrictEqual(
          Arr.map(seen, (s) => offsetOf(s.url)),
          [100, 200],
        );
      }),
    ),
  );

  it.effect(
    'MMLU-Pro: a rows.part of another total, or that does not decode, is dropped: the download starts at 0',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dataDir = yield* temp;
          const seen: Array<Seen> = [];
          const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end(), rowsHandler(seen));
          yield* seedPartial(dataDir, 999, 50);
          const datasets = yield* datasetsOn({ hub, rows, dataDir });
          const dataset = yield* datasets.load('mmlu-pro');
          // The page at the kept offset says the total changed: the kept questions go, every page is asked.
          assert.deepStrictEqual(
            Arr.map(seen, (s) => offsetOf(s.url)),
            [50, 0, 100, 200],
          );
          assert.strictEqual(dataset.questions.length, 300);
          assert.isFalse(Arr.some(dataset.questions, (q) => Str.startsWith('seeded-')(q.id)));
          yield* hasFiles(dataDir, 'mmlu-pro', [`${dataset.version}.json`]);

          const otherDir = yield* temp;
          const dir = yield* cacheDir(otherDir, 'mmlu-pro');
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(`${dir}/rows.part`, '{"num_rows_total":300');
          seen.length = 0;
          const other = yield* datasetsOn({ hub, rows, dataDir: otherDir });
          const again = yield* other.load('mmlu-pro');
          assert.deepStrictEqual(again, dataset);
          assert.deepStrictEqual(
            Arr.map(seen, (s) => offsetOf(s.url)),
            [0, 100, 200],
          );
        }),
      ),
  );

  it.effect('MMLU-Pro: questions that do not make a dataset (an id twice across pages) remove rows.part', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const repeat = rowsHandler(seen, () => undefined, 200);
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (req, res) => {
            // The second page repeats the first one.
            req.url = Str.replace('offset=100', 'offset=0')(req.url ?? '');
            repeat(req, res);
          },
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const error = yield* failsWith(datasets.load('mmlu-pro'));
        assert.instanceOf(error, DatasetInvalid);
        assert.strictEqual(seen.length, 2);
        yield* hasFiles(dataDir, 'mmlu-pro', []);
      }),
    ),
  );

  it.effect('MMLU-Pro: a 429 with Retry-After: 1 waits that second, then the dataset loads', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, (offset, attempt) =>
            offset === 100 && attempt === 1 ? { status: 429, headers: { 'retry-after': '1' } } : undefined,
          ),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, retryDelays: ['1 millis'] });
        const { value: dataset, ms } = yield* timed(datasets.load('mmlu-pro'));
        assert.strictEqual(dataset.questions.length, 300);
        assert.strictEqual(seen.length, 4);
        assert.isAtLeast(ms, 950);
      }),
    ),
  );

  it.effect('MMLU-Pro: the pages are asked pageInterval apart', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end(), rowsHandler(seen));
        const datasets = yield* datasetsOn({ hub, rows, dataDir, pageInterval: '150 millis' });
        const { value: dataset, ms } = yield* timed(datasets.load('mmlu-pro'));
        assert.strictEqual(dataset.questions.length, 300);
        // Three pages: two intervals, none before the first.
        assert.isAtLeast(ms, 290);
      }),
    ),
  );

  it.effect('MMLU-Pro: a 429 is retried, then the dataset loads', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, (offset, attempt) => (offset === 100 && attempt === 1 ? 429 : undefined)),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const dataset = yield* datasets.load('mmlu-pro');
        assert.strictEqual(dataset.questions.length, 300);
        assert.strictEqual(seen.length, 4);
      }),
    ),
  );

  it.effect('MMLU-Pro: a 429 on every attempt is HfRateLimited', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, () => 429),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, retryDelays: ['1 millis'] });
        const error = yield* failsWith(datasets.load('mmlu-pro'));
        assert.strictEqual(error._tag, 'HfRateLimited');
        assert.strictEqual(seen.length, 2);
      }),
    ),
  );

  it.effect('MMLU-Pro: a page that does not answer within the page timeout is retried, then HfUnreachable', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          () => {
            // Never answers: the stub's end closes the connection.
          },
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, pageTimeout: '50 millis', retryDelays: ['1 millis'] });
        const error = yield* failsWith(datasets.load('mmlu-pro'));
        assert.strictEqual(error._tag, 'HfUnreachable');
        assert.strictEqual(rows.requests(), 2);
      }),
    ),
  );

  it.effect('MMLU-Pro: a 404 is not retried', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => res.writeHead(404).end(),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const error = yield* failsWith(datasets.load('mmlu-pro'));
        assert.strictEqual(error._tag, 'HfNotFound');
        assert.isFalse(Str.includes(error.message, 'HF_TOKEN'));
        assert.strictEqual(rows.requests(), 1);
      }),
    ),
  );

  it.effect('MMLU-Pro: rows that do not normalise are DatasetInvalid, and nothing is cached', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const base = {
          question_id: 1,
          question: 'q?',
          options: ['a', 'b'],
          answer: 'A',
          answer_index: 0,
          category: 'c',
        };
        const one =
          (row: Record<string, unknown>): Handler =>
          (_, res) =>
            rowsReply(res, [{ row_idx: 0, row }], 1);
        const handlers: ReadonlyArray<Handler> = [
          // The answer is past the options.
          one({ ...base, answer_index: 5 }),
          // A single option.
          one({ ...base, options: ['a'] }),
          // Not the shape of the endpoint.
          (_, res) => jsonReply(res, { rows: 'none' }),
          (_, res) => res.writeHead(200).end('not json'),
          // A page that is empty before the total.
          (_, res) => rowsReply(res, [], 5),
          // The same question twice.
          (_, res) =>
            rowsReply(
              res,
              [
                { row_idx: 0, row: base },
                { row_idx: 1, row: base },
              ],
              2,
            ),
        ];
        for (const handler of handlers) {
          const { hub, rows } = yield* stubs((_, res) => res.writeHead(500).end(), handler);
          const datasets = yield* datasetsOn({ hub, rows, dataDir });
          const error = yield* failsWith(datasets.load('mmlu-pro'));
          assert.instanceOf(error, DatasetInvalid);
          assert.strictEqual(rows.requests(), 1);
        }
        yield* hasFiles(dataDir, 'mmlu-pro', []);
      }),
    ),
  );

  it.effect('MMLU-Pro: a last page shorter than 100 rows ends the download', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, () => undefined, 250),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const dataset = yield* datasets.load('mmlu-pro');
        assert.strictEqual(dataset.questions.length, 250);
        assert.deepStrictEqual(
          Arr.map(seen, (s) => offsetOf(s.url)),
          [0, 100, 200],
        );
        yield* hasFiles(dataDir, 'mmlu-pro', [`${dataset.version}.json`]);
      }),
    ),
  );

  it.effect('MMLU-Pro: a 400 is not retried', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const seen: Array<Seen> = [];
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          rowsHandler(seen, (offset) => (offset === 100 ? 400 : undefined)),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, retryDelays: ['1 millis', '1 millis'] });
        const error = yield* failsWith(datasets.load('mmlu-pro'));
        assert.strictEqual(error._tag, 'HfUnreachable');
        assert.isFalse(Str.includes(error.message, 'HF_TOKEN'));
        assert.deepStrictEqual(
          Arr.map(seen, (s) => offsetOf(s.url)),
          [0, 100],
        );
        // A refusal is not about the rows received: they are kept.
        yield* hasFiles(dataDir, 'mmlu-pro', ['rows.part']);
      }),
    ),
  );

  it.effect('GPQA: a file of another revision is not the dataset: it downloads, and keeps both files', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* temp;
        const older: Dataset = {
          benchmark: 'gpqa-diamond',
          version: 'an-older-revision',
          questions: [{ id: 'old', question: 'Invented?', choices: ['x', 'y'], answer: 0, category: null }],
        };
        const dir = yield* cacheDir(dataDir, 'gpqa-diamond');
        yield* fs.makeDirectory(dir, { recursive: true });
        const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(older);
        yield* fs.writeFileString(`${dir}/an-older-revision.json`, text);
        const { hub, rows } = yield* stubs((req, res) => {
          if (req.url === GPQA_PATH) csvReply(res, GPQA_CSV);
          else res.writeHead(404).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        yield* isCached(datasets, 'gpqa-diamond', false);
        const dataset = yield* datasets.load('gpqa-diamond');
        assert.strictEqual(dataset.version, GPQA_REVISION);
        assert.strictEqual(hub.requests(), 1);
        yield* hasFiles(dataDir, 'gpqa-diamond', [`${GPQA_REVISION}.json`, 'an-older-revision.json']);
        yield* isCached(datasets, 'gpqa-diamond', true);
      }),
    ),
  );

  it.effect('a cache file already there is taken as is, with no request', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* temp;
        const seeded: Dataset = {
          benchmark: 'mmlu-pro',
          version: 'fnv1a-00000000',
          questions: [{ id: '1', question: 'Invented?', choices: ['x', 'y'], answer: 1, category: null }],
        };
        const dir = yield* cacheDir(dataDir, 'mmlu-pro');
        yield* fs.makeDirectory(dir, { recursive: true });
        const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(seeded);
        yield* fs.writeFileString(`${dir}/${seeded.version}.json`, text);
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => res.writeHead(500).end(),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        yield* isCached(datasets, 'mmlu-pro', true);
        yield* isCached(datasets, 'gpqa-diamond', false);
        const loaded = yield* datasets.load('mmlu-pro');
        assert.deepStrictEqual(loaded, seeded);
        assert.strictEqual(hub.requests() + rows.requests(), 0);
      }),
    ),
  );

  it.effect(
    'several cache files: the most recently modified one is taken; a .tmp or rows.part file is not a cache',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dataDir = yield* temp;
          const dataset = (version: string): Dataset => ({
            benchmark: 'mmlu-pro',
            version,
            questions: [{ id: '1', question: version, choices: ['x', 'y'], answer: 0, category: null }],
          });
          const dir = yield* cacheDir(dataDir, 'mmlu-pro');
          yield* fs.makeDirectory(dir, { recursive: true });
          const write = Effect.fnUntraced(function* (name: string, value: Dataset, mtime: number) {
            const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(value);
            yield* fs.writeFileString(`${dir}/${name}`, text);
            yield* fs.utimes(`${dir}/${name}`, mtime, mtime);
          });
          yield* write('fnv1a-newer.json', dataset('fnv1a-newer'), 2_000_000);
          yield* write('fnv1a-older.json', dataset('fnv1a-older'), 1_000_000);
          yield* write('fnv1a-partial.json.tmp', dataset('fnv1a-partial'), 3_000_000);
          yield* write('rows.part', dataset('rows-part'), 4_000_000);
          yield* write('rows.part.tmp', dataset('rows-part-tmp'), 5_000_000);
          const { hub, rows } = yield* stubs(
            (_, res) => res.writeHead(500).end(),
            (_, res) => res.writeHead(500).end(),
          );
          const datasets = yield* datasetsOn({ hub, rows, dataDir });
          const loaded = yield* datasets.load('mmlu-pro');
          assert.strictEqual(loaded.version, 'fnv1a-newer');
          assert.strictEqual(hub.requests() + rows.requests(), 0);
        }),
      ),
  );

  it.effect('a rows.part alone is not a cache', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        yield* seedPartial(dataDir, 300, 100);
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => res.writeHead(500).end(),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        yield* isCached(datasets, 'mmlu-pro', false);
        assert.strictEqual(hub.requests() + rows.requests(), 0);
      }),
    ),
  );

  it.effect('a cache file that is not a dataset is DatasetInvalid', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* temp;
        const dir = yield* cacheDir(dataDir, 'gpqa-diamond');
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(`${dir}/${GPQA_REVISION}.json`, '{"benchmark":"gpqa-diamond"');
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => res.writeHead(500).end(),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const error = yield* failsWith(datasets.load('gpqa-diamond'));
        assert.instanceOf(error, DatasetInvalid);
        assert.strictEqual(hub.requests(), 0);
      }),
    ),
  );

  it.effect('offline (LLAMA_WEBUI_TEST_OFFLINE=1): HfUnreachable for both benchmarks, nothing cached', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs(
          (_, res) => res.writeHead(500).end(),
          (_, res) => res.writeHead(500).end(),
        );
        const datasets = yield* datasetsOn({ hub, rows, dataDir, env: { LLAMA_WEBUI_TEST_OFFLINE: '1' } });
        for (const benchmark of ['gpqa-diamond', 'mmlu-pro'] as const) {
          const error = yield* failsWith(datasets.load(benchmark));
          assert.strictEqual(error._tag, 'HfUnreachable');
          assert.isTrue(Str.includes(error.message, 'fetch failed'));
          yield* hasFiles(dataDir, benchmark, []);
        }
        assert.strictEqual(hub.requests() + rows.requests(), 0);
      }),
    ),
  );

  it.effect('two loads at once of one benchmark download it once', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataDir = yield* temp;
        const { hub, rows } = yield* stubs((req, res) => {
          if (req.url === GPQA_PATH) later(50, () => csvReply(res, GPQA_CSV));
          else res.writeHead(404).end();
        });
        const datasets = yield* datasetsOn({ hub, rows, dataDir });
        const [a, b] = yield* Effect.all([datasets.load('gpqa-diamond'), datasets.load('gpqa-diamond')], {
          concurrency: 2,
        });
        assert.deepStrictEqual(a, b);
        assert.strictEqual(hub.requests(), 1);
      }),
    ),
  );

  it.effect('layerFixed serves the datasets it was given', () =>
    Effect.gen(function* () {
      const fixed: Dataset = {
        benchmark: 'gpqa-diamond',
        version: 'v',
        questions: [{ id: 'a', question: 'Invented?', choices: ['x', 'y'], answer: 0, category: null }],
      };
      const datasets = yield* Layer.build(QualityDatasets.layerFixed([fixed])).pipe(
        Effect.map(Context.get(QualityDatasets)),
        Effect.scoped,
      );
      const loaded = yield* datasets.load('gpqa-diamond');
      assert.deepStrictEqual(loaded, fixed);
      yield* isCached(datasets, 'gpqa-diamond', true);
      yield* isCached(datasets, 'mmlu-pro', false);
      const error = yield* failsWith(datasets.load('mmlu-pro'));
      assert.instanceOf(error, DatasetInvalid);
    }),
  );
});
