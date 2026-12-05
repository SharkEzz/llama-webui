import { HfRateLimited, HfUnreachable, QualityBenchmark } from '@llama-webui/shared';
import {
  Array as Arr,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Schema,
  type Scope,
  Semaphore,
  String as Str,
} from 'effect';
import { type HttpClientError, HttpClientRequest } from 'effect/http';
import { AppConfig } from '../config/AppConfig.ts';
import { type HubError, hubError, reasonOf } from '../hf/HfClient.ts';
import { HfHttp } from '../hf/HfHttp.ts';
import { hfEndpoint, hfToken, hubHeaders } from '../hf/token.ts';
import { parseCsv } from './csv.ts';
import { fixedOrder, fnv1a } from './order.ts';

/** The revision of `Idavidrein/gpqa` the questions are read at: it is the version of the dataset. */
export const GPQA_REVISION = '83022cefff930aea54f654c0b282e74b9eeda5c6';
const GPQA_REPO = 'Idavidrein/gpqa';
const GPQA_FILE = 'gpqa_diamond.csv';
const MMLU_PRO_REPO = 'TIGER-Lab/MMLU-Pro';
/** The rows of a page the datasets server gives at most. */
const PAGE_LENGTH = 100;
/** How many redirects the GPQA download follows (the Hub's `resolve` answers one, to the CDN): the next one fails it. */
const MAX_REDIRECTS = 6;
/** The filler the MMLU-Pro options are padded with. */
const FILLER = 'N/A';

/** A multiple-choice question: `answer` is the index of the right one in `choices`. */
export const McqQuestion = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  choices: Schema.Array(Schema.String),
  answer: Schema.Int,
  category: Schema.NullOr(Schema.String),
});
export type McqQuestion = typeof McqQuestion.Type;

/** A benchmark's questions as they are cached: in the fixed order, at the version they were read at. */
export const Dataset = Schema.Struct({
  benchmark: QualityBenchmark,
  version: Schema.String,
  questions: McqQuestion.pipe(Schema.Array),
});
export type Dataset = typeof Dataset.Type;

/** What was read for a dataset does not make questions (or a cached file is not a dataset). */
export class DatasetInvalid extends Schema.TaggedError<DatasetInvalid, { readonly DatasetInvalid: unique symbol }>()(
  'DatasetInvalid',
  { message: Schema.String },
) {}

const invalid = (message: string): DatasetInvalid => DatasetInvalid.make({ message });

const DatasetJson = Schema.fromJsonString(Dataset);
const QuestionsJson = Schema.fromJsonString(McqQuestion.pipe(Schema.Array));

/** The GPQA columns a question is made of. */
const GPQA_COLUMNS = {
  id: 'Record ID',
  question: 'Question',
  correct: 'Correct Answer',
  incorrect: ['Incorrect Answer 1', 'Incorrect Answer 2', 'Incorrect Answer 3'],
  category: 'High-level domain',
} as const;

/** The questions of a GPQA Diamond CSV: `[correct, incorrect 1..3]`, the right one first (the shuffle comes later). */
const gpqaQuestions = (text: string): Effect.Effect<ReadonlyArray<McqQuestion>, DatasetInvalid> =>
  Effect.gen(function* () {
    const parsed = yield* Effect.fromResult(parseCsv(text)).pipe(
      Effect.mapError((reason) => invalid(`${GPQA_FILE} is truncated: ${reason}`)),
    );
    const rows = Arr.filter(parsed, (row) => !(row.length === 1 && row[0] === ''));
    const [header = []] = rows;
    const column = (name: string) => Arr.findFirstIndex(header, (cell) => Str.trim(cell) === name);
    const index = (name: string) =>
      Effect.fromOption(column(name)).pipe(Effect.mapError(() => invalid(`${GPQA_FILE} has no "${name}" column`)));
    const at = {
      id: yield* index(GPQA_COLUMNS.id),
      question: yield* index(GPQA_COLUMNS.question),
      correct: yield* index(GPQA_COLUMNS.correct),
      incorrect: yield* Effect.forEach(GPQA_COLUMNS.incorrect, index),
      category: yield* index(GPQA_COLUMNS.category),
    };
    const widest = Math.max(at.id, at.question, at.correct, at.category, ...at.incorrect);
    const questions = yield* Effect.forEach(Arr.drop(rows, 1), (row, n) =>
      Effect.gen(function* () {
        if (row.length <= widest) {
          return yield* invalid(`${GPQA_FILE}: row ${n + 2} has ${row.length} fields, expected at least ${widest + 1}`);
        }
        const cell = (i: number) => Str.trim(row[i] ?? '');
        const question = cell(at.question);
        const choices = Arr.map([at.correct, ...at.incorrect], cell);
        if (cell(at.id) === '' || question === '' || Arr.some(choices, (choice) => choice === '')) {
          return yield* invalid(`${GPQA_FILE}: row ${n + 2} has an empty id, question or choice`);
        }
        const category = cell(at.category);
        return {
          id: cell(at.id),
          question,
          choices,
          answer: 0,
          category: category === '' ? null : category,
        } satisfies McqQuestion;
      }),
    );
    return yield* distinct(questions, GPQA_FILE);
  });

/** `questions` when there is at least one and no id comes twice. */
const distinct = (
  questions: ReadonlyArray<McqQuestion>,
  source: string,
): Effect.Effect<ReadonlyArray<McqQuestion>, DatasetInvalid> => {
  if (questions.length === 0) return Effect.fail(invalid(`${source} has no question`));
  if (new Set(Arr.map(questions, (q) => q.id)).size !== questions.length) {
    return Effect.fail(invalid(`${source} has the same question id twice`));
  }
  return Effect.succeed(questions);
};

/** A page of the rows endpoint: only what a question needs, the rest ignored. */
const RowsPage = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      row: Schema.Struct({
        question_id: Schema.Int,
        question: Schema.String,
        options: Schema.String.pipe(Schema.Array),
        answer_index: Schema.Int,
        category: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      }),
    }),
  ),
  num_rows_total: Schema.Int,
});
type RowsPage = typeof RowsPage.Type;

/** An MMLU-Pro row as a question: the `N/A` options dropped (the answer kept even if it is one) and `answer` with them. */
const mmluQuestion = (row: RowsPage['rows'][number]['row']): Effect.Effect<McqQuestion, DatasetInvalid> => {
  const { question_id: id, options, answer_index: answer } = row;
  if (answer < 0 || answer >= options.length) {
    return Effect.fail(
      invalid(`MMLU-Pro question ${id}: the answer ${answer} is not one of its ${options.length} options`),
    );
  }
  const kept = Arr.filter(options, (option, i) => i === answer || option !== FILLER);
  if (kept.length < 2) return Effect.fail(invalid(`MMLU-Pro question ${id} has fewer than two options`));
  return Effect.succeed({
    id: String(id),
    question: row.question,
    choices: kept,
    answer: Arr.length(Arr.filter(Arr.take(options, answer), (option) => option !== FILLER)),
    category: row.category ?? null,
  });
};

const unreachable = (reason: string): HfUnreachable =>
  HfUnreachable.make({ message: `Hugging Face unreachable: ${reason}` });

/**
 * A failure the next attempt may not have, and the error it ends with when none is left: the network (a request that
 * gets no answer, a body that breaks off), a page that stalls, the 408, the 429 and the 5xx. Any other failure is final.
 */
class Transient extends Schema.TaggedError<Transient, { readonly Transient: unique symbol }>()('Transient', {
  error: Schema.Union([HfUnreachable, HfRateLimited]),
}) {}

const transport = (error: HttpClientError.HttpClientError): Transient =>
  Transient.make({ error: error.pipe(reasonOf, unreachable) });

/** A file of a cache folder and when it was last modified (ms). */
interface Stamped {
  readonly name: string;
  readonly mtime: number;
}

/** What `load` fails with when the benchmark has no dataset (`layerFixed`). */
const missing = (benchmark: QualityBenchmark): DatasetInvalid => invalid(`No dataset for ${benchmark}`);

/** The name of a dataset file: its version, whatever the version says (a `/` would leave the folder). */
const fileName = (version: string): string => `${Str.replaceAll(version, '/', '_')}.json`;

type LoadError = HubError | DatasetInvalid;

/** The questions of the quality benchmarks, downloaded once, normalised and kept under the data folder. */
export class QualityDatasets extends Context.Service<
  QualityDatasets,
  {
    /**
     * The dataset of `benchmark`: its file in `<data dir>/quality/<benchmark>/` when there is one (taken as it is: GPQA's
     * is the one of the pinned revision, so a new revision downloads again; MMLU-Pro's the newest, its version being
     * the hash of its content), else downloaded (GPQA: one file of the Hub at a pinned revision, its redirects followed by hand and the
     * token sent to the endpoint only; MMLU-Pro: the pages of the datasets server, without a token), normalised,
     * put in fixed order and written once complete. A download that fails leaves nothing behind.
     */
    readonly load: (benchmark: QualityBenchmark) => Effect.Effect<Dataset, LoadError>;
    /** Whether a dataset file of `benchmark` is on the disk (no network). */
    readonly cached: (benchmark: QualityBenchmark) => Effect.Effect<boolean>;
  }
>()('@llama-webui/app/server/quality/QualityDatasets') {
  /**
   * `rowsEndpoint` is the origin of the datasets server (MMLU-Pro always comes from there, whatever `HF_ENDPOINT`
   * says); each page is asked under `pageTimeout`, a transient failure of one is asked again after each of
   * `retryDelays` in turn.
   */
  static readonly layerWith = (options: {
    readonly rowsEndpoint: string;
    readonly pageTimeout: Duration.Input;
    readonly retryDelays: ReadonlyArray<Duration.Input>;
  }): Layer.Layer<QualityDatasets, never, HfHttp | FileSystem.FileSystem | Path.Path | AppConfig> =>
    Layer.effect(
      QualityDatasets,
      Effect.gen(function* () {
        const http = yield* HfHttp;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { dataDir } = yield* AppConfig;
        // The configuration (the endpoint, the token) is the one the service was built with.
        const config = yield* ConfigProvider.ConfigProvider;
        const pageTimeout = Duration.fromInputUnsafe(options.pageTimeout);
        const delays = Arr.map(options.retryDelays, Duration.fromInputUnsafe);
        const locks: Record<QualityBenchmark, Semaphore.Semaphore> = {
          'gpqa-diamond': yield* Semaphore.make(1),
          'mmlu-pro': yield* Semaphore.make(1),
        };

        const dirOf = (benchmark: QualityBenchmark) => path.join(dataDir, 'quality', benchmark);

        /** The newest `.json` file of the folder of `benchmark`: none when the folder has none, or is not there. */
        const newest = Effect.fnUntraced(function* (benchmark: QualityBenchmark) {
          const dir = dirOf(benchmark);
          const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          const stamped = yield* Effect.forEach(
            Arr.filter(names, Str.endsWith('.json')),
            (name) =>
              fs.stat(path.join(dir, name)).pipe(
                Effect.map((info) => ({
                  name,
                  mtime: Option.match(info.mtime, { onNone: () => 0, onSome: (d) => d.getTime() }),
                })),
                Effect.option,
              ),
            { concurrency: 8 },
          );
          const newestFirst = Order.combine(
            Order.mapInput(Order.flip(Order.Number), (entry: Stamped) => entry.mtime),
            Order.mapInput(Order.String, (entry: Stamped) => entry.name),
          );
          return Option.map(Arr.head(Arr.sort(Arr.getSomes(stamped), newestFirst)), (entry) =>
            path.join(dir, entry.name),
          );
        });

        /** The file `load` takes: GPQA's version is known (the pinned revision), MMLU-Pro's is the newest file's. */
        const existing = Effect.fnUntraced(function* (benchmark: QualityBenchmark) {
          if (benchmark === 'mmlu-pro') return yield* newest(benchmark);
          const file = path.join(dirOf(benchmark), fileName(GPQA_REVISION));
          const found = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
          return found ? Option.some(file) : Option.none<string>();
        });

        const read = (file: string, benchmark: QualityBenchmark) =>
          fs.readFileString(file).pipe(
            Effect.mapError((error) => invalid(`Cannot read the ${benchmark} dataset ${file}: ${error.message}`)),
            Effect.flatMap((text) =>
              Schema.decodeEffect(DatasetJson)(text).pipe(
                Effect.mapError(() =>
                  invalid(`${file} is not a ${benchmark} dataset (delete it to download it again)`),
                ),
              ),
            ),
          );

        /** `dataset` written to its file once complete: to `<name>.tmp`, then renamed. A failure is logged, not fatal. */
        const store = (dataset: Dataset) => {
          const dir = dirOf(dataset.benchmark);
          const file = path.join(dir, fileName(dataset.version));
          const tmp = `${file}.tmp`;
          return Effect.gen(function* () {
            const text = yield* Schema.encodeEffect(DatasetJson)(dataset).pipe(Effect.orDie);
            yield* fs.makeDirectory(dir, { recursive: true });
            yield* fs.writeFileString(tmp, text);
            yield* fs.rename(tmp, file);
          }).pipe(
            Effect.onError(() => fs.remove(tmp, { force: true }).pipe(Effect.ignore)),
            Effect.catch((error) =>
              Effect.logWarning(`[llama-webui] cannot keep the ${dataset.benchmark} dataset: ${error.message}`),
            ),
          );
        };

        /** `attempt`, asked again after each of the delays while it fails in a transient way. */
        const retrying = <A>(
          attempt: Effect.Effect<A, LoadError | Transient>,
          what: string,
        ): Effect.Effect<A, LoadError> => {
          const next = (done: number): Effect.Effect<A, LoadError> =>
            attempt.pipe(
              Effect.catchTag('Transient', ({ error }) => {
                const delay = Arr.get(delays, done);
                if (Option.isNone(delay)) return Effect.fail(error);
                return Effect.logWarning(`[llama-webui] ${what}: ${error.message}, retrying`).pipe(
                  Effect.andThen(Effect.sleep(delay.value)),
                  Effect.andThen(next(done + 1)),
                );
              }),
            );
          return next(0);
        };

        /** `effect` in a scope of its own, under the page timeout: the request is aborted when either ends. */
        const bounded = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
          effect.pipe(
            Effect.scoped,
            Effect.timeoutOrElse({
              duration: pageTimeout,
              orElse: () =>
                Transient.make({
                  error: unreachable(`no answer in ${Math.round(Duration.toMillis(pageTimeout) / 1000)} s`),
                }),
            }),
          );

        /** GPQA Diamond: the Hub's file at the pinned revision, the token kept to the endpoint's origin. */
        const downloadGpqa = bounded(
          Effect.gen(function* () {
            const { token } = yield* hfToken.pipe(Effect.provideService(FileSystem.FileSystem, fs));
            const endpoint = yield* hfEndpoint;
            const origin = Option.map(Option.fromNullishOr(URL.parse(endpoint)), (url) => url.origin);
            let url = `${endpoint}/datasets/${GPQA_REPO}/resolve/${GPQA_REVISION}/${GPQA_FILE}`;
            for (let hops = 0; ; hops++) {
              const onEndpoint = Option.exists(origin, (o) => URL.parse(url)?.origin === o);
              const response = yield* http
                .execute(HttpClientRequest.get(url, { headers: hubHeaders(onEndpoint ? token : null) }))
                .pipe(Effect.mapError((error) => error.pipe(reasonOf, unreachable)));
              const location = response.headers.location;
              if (response.status >= 300 && response.status < 400 && location !== undefined) {
                if (hops === MAX_REDIRECTS) return yield* unreachable('too many redirects');
                const next = URL.parse(location, url);
                if (next === null) return yield* unreachable(`invalid redirect to ${location}`);
                url = next.href;
                continue;
              }
              if (response.status < 200 || response.status >= 300) {
                return yield* hubError(response, { repo: GPQA_REPO, hasToken: token !== null });
              }
              return yield* response.text.pipe(Effect.mapError((error) => error.pipe(reasonOf, unreachable)));
            }
          }),
        ).pipe(
          Effect.catchTag('Transient', ({ error }) => Effect.fail(error)),
          Effect.flatMap(gpqaQuestions),
        );

        /** One page of MMLU-Pro rows, no token: the datasets server is not the Hub. */
        const rowsPage = (offset: number) =>
          bounded(
            Effect.gen(function* () {
              const response = yield* http
                .execute(
                  HttpClientRequest.get(`${options.rowsEndpoint}/rows`, {
                    headers: hubHeaders(null),
                    urlParams: [
                      ['dataset', MMLU_PRO_REPO],
                      ['config', 'default'],
                      ['split', 'test'],
                      ['offset', String(offset)],
                      ['length', String(PAGE_LENGTH)],
                    ],
                  }),
                )
                .pipe(Effect.mapError(transport));
              if (response.status < 200 || response.status >= 300) {
                // No token goes to the datasets server: the hint to set one does not apply (`hasToken: true`).
                const error = hubError(response, { repo: MMLU_PRO_REPO, hasToken: true });
                const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
                if (retryable && (error._tag === 'HfUnreachable' || error._tag === 'HfRateLimited')) {
                  return yield* Transient.make({ error });
                }
                return yield* error;
              }
              const text = yield* response.text.pipe(Effect.mapError(transport));
              return yield* Schema.decodeEffect(Schema.fromJsonString(RowsPage))(text).pipe(
                Effect.mapError(() =>
                  invalid(`The datasets server sent a page of MMLU-Pro (offset ${offset}) that is not rows`),
                ),
              );
            }),
          );

        /** Every page of MMLU-Pro, in order, retried on transient failures; the questions once all have arrived. */
        const downloadMmluPro = Effect.gen(function* () {
          const questions: Array<McqQuestion> = [];
          let offset = 0;
          let total = 0;
          do {
            const page = yield* retrying(rowsPage(offset), `MMLU-Pro rows at ${offset}`);
            total = page.num_rows_total;
            if (page.rows.length === 0 && offset < total) {
              return yield* invalid(`The datasets server sent an empty page of MMLU-Pro at ${offset} of ${total}`);
            }
            for (const { row } of page.rows) {
              const question = yield* mmluQuestion(row);
              questions.push(question);
            }
            offset += page.rows.length;
          } while (offset < total);
          if (questions.length !== total) {
            return yield* invalid(`The datasets server announced ${total} MMLU-Pro rows and sent ${questions.length}`);
          }
          return yield* distinct(questions, 'MMLU-Pro');
        });

        const download = (benchmark: QualityBenchmark): Effect.Effect<Dataset, LoadError> => {
          switch (benchmark) {
            case 'gpqa-diamond':
              return downloadGpqa.pipe(
                Effect.map((questions) => ({
                  benchmark,
                  version: GPQA_REVISION,
                  questions: fixedOrder(questions, (q) => q.id),
                })),
              );
            case 'mmlu-pro':
              return downloadMmluPro.pipe(
                Effect.flatMap((questions) => {
                  const ordered = fixedOrder(questions, (q) => q.id);
                  return Schema.encodeEffect(QuestionsJson)(ordered).pipe(
                    Effect.orDie,
                    Effect.map((text) => ({
                      benchmark,
                      version: `fnv1a-${Str.padStart(fnv1a(text).toString(16), 8, '0')}`,
                      questions: ordered,
                    })),
                  );
                }),
              );
          }
        };

        const load = Effect.fn('QualityDatasets.load')(function* (benchmark: QualityBenchmark) {
          const file = yield* existing(benchmark);
          if (Option.isSome(file)) return yield* read(file.value, benchmark);
          yield* Effect.logInfo(`[llama-webui] downloading the ${benchmark} dataset`);
          const dataset = yield* download(benchmark);
          yield* store(dataset);
          yield* Effect.logInfo(`[llama-webui] ${benchmark} dataset ready: ${dataset.questions.length} questions`);
          return dataset;
        });

        return QualityDatasets.of({
          // One download of a benchmark at a time: the second caller finds the file the first one wrote.
          load: (benchmark) =>
            locks[benchmark]
              .withPermits(1)(load(benchmark))
              .pipe(Effect.provideService(ConfigProvider.ConfigProvider, config)),
          cached: (benchmark) => existing(benchmark).pipe(Effect.map(Option.isSome)),
        });
      }),
    );

  /** The service of the app: the datasets server, a page within 30 s, a transient failure asked again after 2, 5, 10 s. */
  static readonly layer: Layer.Layer<QualityDatasets, never, HfHttp | FileSystem.FileSystem | Path.Path | AppConfig> =
    QualityDatasets.layerWith({
      rowsEndpoint: 'https://datasets-server.huggingface.co',
      pageTimeout: '30 seconds',
      retryDelays: ['2 seconds', '5 seconds', '10 seconds'],
    });

  /** For tests: these datasets, no disk and no network. A benchmark without one fails with `DatasetInvalid`. */
  static readonly layerFixed = (datasets: ReadonlyArray<Dataset>): Layer.Layer<QualityDatasets> =>
    Layer.succeed(
      QualityDatasets,
      QualityDatasets.of({
        load: (benchmark) =>
          Effect.fromOption(Arr.findFirst(datasets, (dataset) => dataset.benchmark === benchmark)).pipe(
            Effect.mapError(() => missing(benchmark)),
          ),
        cached: (benchmark) => Effect.succeed(Arr.some(datasets, (dataset) => dataset.benchmark === benchmark)),
      }),
    );
}
