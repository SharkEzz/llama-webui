import {
  QualityBenchmark,
  type QualityCounts,
  type QualityItem,
  QualityItemStatus,
  type QualityRun,
  QualityRunStatus,
  QualitySamplingStored,
  QualityServer,
  runInterval,
} from '@llama-webui/shared';
import { Array as Arr, Clock, Context, Effect, Layer, Option, Schema, Struct } from 'effect';
import { SqlClient, SqlSchema } from 'effect/sql';
import { IdRow } from '../db/rows.ts';

/** The error of a run left `preparing` or `running` when llama-webui stopped. */
const INTERRUPTED = { tag: 'Interrupted', message: 'interrupted (llama-webui stopped)' } as const;

const RunError = Schema.Struct({ tag: Schema.String, message: Schema.String });
type RunError = typeof RunError.Type;

const SamplingJson = Schema.fromJsonString(QualitySamplingStored);
const ServerJson = Schema.fromJsonString(QualityServer);
const ErrorJson = Schema.fromJsonString(RunError);
const encodeSampling = Schema.encodeEffect(SamplingJson);
const encodeServer = Schema.encodeEffect(ServerJson);
const encodeError = Schema.encodeEffect(ErrorJson);

/** A row of `quality_runs`, its JSON columns decoded. */
const Row = Schema.Struct({
  id: Schema.Int,
  benchmark: QualityBenchmark,
  size: Schema.Int,
  samples: Schema.Int,
  concurrency: Schema.Int,
  sampling_json: SamplingJson,
  status: QualityRunStatus,
  error_json: Schema.NullOr(ErrorJson),
  server_json: ServerJson,
  model_path: Schema.NullOr(Schema.String),
  profile_id: Schema.NullOr(Schema.Int),
  dataset_version: Schema.String,
  prompt_version: Schema.Int,
  total_items: Schema.Int,
  created_at: Schema.Int,
  started_at: Schema.NullOr(Schema.Int),
  finished_at: Schema.NullOr(Schema.Int),
  paused_ms: Schema.Int,
});

/** A row of `quality_items`. */
const ItemRow = Schema.Struct({
  question_id: Schema.String,
  sample: Schema.Int,
  status: QualityItemStatus,
  extracted: Schema.NullOr(Schema.String),
  expected: Schema.String,
  tokens: Schema.NullOr(Schema.Int),
  duration_ms: Schema.Int,
  content: Schema.String,
});

/** A row of `quality_items` without its reply. */
const OutcomeRow = ItemRow.mapFields(Struct.omit(['content']));

/** What the score of a run reads of an item: its question, sample and outcome, and its tokens (not the reply). */
const ScoredRow = Schema.Struct({
  question_id: Schema.String,
  sample: Schema.Int,
  status: QualityItemStatus,
  tokens: Schema.NullOr(Schema.Int),
});

/** An item without its reply: what a score, a comparison or a resume's plan reads. */
export interface ScoredQualityItem {
  readonly questionId: string;
  readonly sample: number;
  readonly status: QualityItemStatus;
}

const itemOf = (row: typeof ItemRow.Type): QualityItem => ({
  questionId: row.question_id,
  sample: row.sample,
  status: row.status,
  extracted: row.extracted,
  expected: row.expected,
  tokens: row.tokens,
  durationMs: row.duration_ms,
  content: row.content,
});

/** A new run: its settings, the server it measures and the number of items planned. */
export interface NewQualityRun {
  readonly benchmark: QualityBenchmark;
  readonly size: number;
  readonly samples: number;
  readonly concurrency: number;
  readonly sampling: QualitySamplingStored;
  readonly server: QualityServer;
  readonly modelPath: string | null;
  readonly profileId: number | null;
  /** `''` until the dataset is loaded (`setStatus(…, { datasetVersion })`). */
  readonly datasetVersion: string;
  readonly promptVersion: number;
  readonly totalItems: number;
}

/** The quality runs (`quality_runs`) and their items (`quality_items`), one per sample of a question. */
export class QualityRunsRepo extends Context.Service<
  QualityRunsRepo,
  {
    /** A new run, `preparing`; its profile is kept only if it still exists (else none). */
    readonly create: (input: NewQualityRun) => Effect.Effect<QualityRun>;
    /** A run, its counts, score, interval and tokens computed from its items. */
    readonly get: (id: number) => Effect.Effect<Option.Option<QualityRun>>;
    /** Every run, the newest first. */
    readonly list: Effect.Effect<ReadonlyArray<QualityRun>>;
    /** The items of a run, in the order they were first written. */
    readonly items: (id: number) => Effect.Effect<ReadonlyArray<QualityItem>>;
    /** The items of a run without their reply text, in the order they were first written: what a list of them shows. */
    readonly outcomes: (id: number) => Effect.Effect<ReadonlyArray<Omit<QualityItem, 'content'>>>;
    /** The items of one question of a run, with their replies, by sample. */
    readonly questionItems: (id: number, questionId: string) => Effect.Effect<ReadonlyArray<QualityItem>>;
    /** The items of a run without their reply text (`content`), in the order they were first written. */
    readonly scoredItems: (id: number) => Effect.Effect<ReadonlyArray<ScoredQualityItem>>;
    /** Writes an item, replacing the one of the same question and sample (an error retried). */
    readonly putItem: (runId: number, item: QualityItem) => Effect.Effect<void>;
    /** Sets the status, and the error, the dataset version, the number of items planned and the times when given. */
    readonly setStatus: (
      id: number,
      status: QualityRunStatus,
      options?: {
        readonly error?: RunError | null;
        readonly datasetVersion?: string;
        readonly totalItems?: number;
        readonly startedAt?: number;
        readonly finishedAt?: number | null;
        readonly pausedMs?: number;
      },
    ) => Effect.Effect<QualityRun>;
    /**
     * The newest `done` run of `benchmark` on `modelPath` that answered something (an item not `error`, with tokens),
     * with its active time: the sum of the durations of its answered items, in ms (a resumed run's pause is not in it).
     */
    readonly latestDone: (
      benchmark: QualityBenchmark,
      modelPath: string,
    ) => Effect.Effect<Option.Option<{ readonly run: QualityRun; readonly activeMs: number }>>;
    /** Deletes the run and its items (cascade): whether it was there. */
    readonly delete: (id: number) => Effect.Effect<boolean>;
    /**
     * At startup: a run left `preparing` or `running` becomes `interrupted` (Resume button), its error kept when it has
     * one, else `interrupted (llama-webui stopped)`; how many.
     */
    readonly stopOrphans: Effect.Effect<number>;
  }
>()('@llama-webui/app/server/quality/QualityRunsRepo') {
  static readonly layer: Layer.Layer<QualityRunsRepo, never, SqlClient.SqlClient> = Layer.effect(
    QualityRunsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const findById = SqlSchema.findOneOption({
        Request: Schema.Int,
        Result: Row,
        execute: (id) => sql`SELECT * FROM quality_runs WHERE id = ${id}`,
      });
      const findAll = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Row,
        execute: () => sql`SELECT * FROM quality_runs ORDER BY created_at DESC, id DESC`,
      });
      const findItems = SqlSchema.findAll({
        Request: Schema.Int,
        Result: ItemRow,
        execute: (id) => sql`SELECT question_id, sample, status, extracted, expected, tokens, duration_ms, content
          FROM quality_items WHERE run_id = ${id} ORDER BY rowid`,
      });
      const findOutcomes = SqlSchema.findAll({
        Request: Schema.Int,
        Result: OutcomeRow,
        execute: (id) => sql`SELECT question_id, sample, status, extracted, expected, tokens, duration_ms
          FROM quality_items WHERE run_id = ${id} ORDER BY rowid`,
      });
      const findQuestionItems = SqlSchema.findAll({
        Request: Schema.Struct({ id: Schema.Int, questionId: Schema.String }),
        Result: ItemRow,
        execute: ({ id, questionId }) => sql`SELECT question_id, sample, status, extracted, expected, tokens,
            duration_ms, content
          FROM quality_items WHERE run_id = ${id} AND question_id = ${questionId} ORDER BY sample`,
      });
      const findLatestDone = SqlSchema.findOneOption({
        Request: Schema.Struct({ benchmark: QualityBenchmark, modelPath: Schema.String }),
        Result: Schema.Struct({ ...Row.fields, active_ms: Schema.Int }),
        execute: ({ benchmark, modelPath }) => sql`SELECT r.*,
            (SELECT COALESCE(SUM(i.duration_ms), 0) FROM quality_items i
              WHERE i.run_id = r.id AND i.status != 'error') AS active_ms
          FROM quality_runs r
          WHERE r.benchmark = ${benchmark} AND r.model_path = ${modelPath} AND r.status = 'done'
            AND EXISTS (SELECT 1 FROM quality_items i WHERE i.run_id = r.id AND i.status != 'error' AND i.tokens > 0)
          ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
      });
      const findScored = SqlSchema.findAll({
        Request: Schema.Int,
        Result: ScoredRow,
        execute: (id) =>
          sql`SELECT question_id, sample, status, tokens FROM quality_items WHERE run_id = ${id} ORDER BY rowid`,
      });

      /** The run of a row, its counts, score and tokens read from its items now. */
      const runOf = Effect.fn('QualityRunsRepo.runOf')(function* (row: typeof Row.Type) {
        const scored = yield* findScored(row.id);
        const counts: { -readonly [K in keyof QualityCounts]: number } = {
          total: row.total_items,
          done: scored.length,
          correct: 0,
          wrong: 0,
          unparsed: 0,
          truncated: 0,
          error: 0,
        };
        let tokens = 0;
        for (const item of scored) {
          counts[item.status] += 1;
          // `unparsed` and `truncated` count as wrong too (`QualityCounts`).
          if (item.status === 'unparsed' || item.status === 'truncated') counts.wrong += 1;
          tokens += item.tokens ?? 0;
        }
        const interval = runInterval(
          Arr.map(scored, (item) => ({ questionId: item.question_id, status: item.status })),
          row.samples,
        );
        const run: QualityRun = {
          id: row.id,
          benchmark: row.benchmark,
          size: row.size,
          samples: row.samples,
          concurrency: row.concurrency,
          sampling: row.sampling_json,
          status: row.status,
          error: row.error_json,
          // The profile may have been deleted since (profile_id ON DELETE SET NULL); the rest is the snapshot.
          server: { ...row.server_json, profileId: row.profile_id },
          datasetVersion: row.dataset_version,
          promptVersion: row.prompt_version,
          counts,
          score: interval?.score ?? null,
          low: interval?.low ?? null,
          high: interval?.high ?? null,
          tokens,
          createdAt: row.created_at,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          pausedMs: row.paused_ms,
        };
        return run;
      });

      /** The run of `id`: a row the caller holds the id of (one missing is a defect). */
      const byId = (id: number) =>
        findById(id).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.die(`quality run ${id} is not in the table`),
              onSome: runOf,
            }),
          ),
        );

      const create = Effect.fn('QualityRunsRepo.create')(
        function* (input: NewQualityRun) {
          const sampling = yield* encodeSampling(input.sampling);
          const server = yield* encodeServer(input.server);
          const now = yield* Clock.currentTimeMillis;
          const row = yield* SqlSchema.findOne({
            Request: Schema.Void,
            Result: IdRow,
            execute: () => sql`INSERT INTO quality_runs(benchmark, size, samples, concurrency, sampling_json, status,
                server_json, model_path, profile_id, dataset_version, prompt_version, total_items, created_at)
              VALUES (${input.benchmark}, ${input.size}, ${input.samples}, ${input.concurrency}, ${sampling},
                'preparing', ${server}, ${input.modelPath},
                (SELECT id FROM profiles WHERE id = CAST(${input.profileId} AS INTEGER)), ${input.datasetVersion},
                ${input.promptVersion}, ${input.totalItems}, ${now})
              RETURNING id`,
          })();
          return yield* byId(row.id);
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die, NoSuchElementError: Effect.die }),
      );

      const get = Effect.fn('QualityRunsRepo.get')(
        function* (id: number) {
          const row = yield* findById(id);
          if (Option.isNone(row)) return Option.none<QualityRun>();
          const run = yield* runOf(row.value);
          return Option.some(run);
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const list = findAll().pipe(
        Effect.flatMap(Effect.forEach(runOf)),
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
        Effect.withSpan('QualityRunsRepo.list'),
      );

      const latestDone = Effect.fn('QualityRunsRepo.latestDone')(
        function* (benchmark: QualityBenchmark, modelPath: string) {
          const row = yield* findLatestDone({ benchmark, modelPath });
          if (Option.isNone(row)) return Option.none<{ readonly run: QualityRun; readonly activeMs: number }>();
          const { active_ms, ...fields } = row.value;
          const run = yield* runOf(fields);
          return Option.some({ run, activeMs: active_ms });
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const items = Effect.fn('QualityRunsRepo.items')(
        function* (id: number) {
          const rows = yield* findItems(id);
          return Arr.map(rows, itemOf);
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const outcomes = Effect.fn('QualityRunsRepo.outcomes')(
        function* (id: number) {
          const rows = yield* findOutcomes(id);
          return Arr.map(rows, (row) => Struct.omit(itemOf({ ...row, content: '' }), ['content']));
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const questionItems = Effect.fn('QualityRunsRepo.questionItems')(
        function* (id: number, questionId: string) {
          const rows = yield* findQuestionItems({ id, questionId });
          return Arr.map(rows, itemOf);
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const scoredItems = Effect.fn('QualityRunsRepo.scoredItems')(
        function* (id: number) {
          const rows = yield* findScored(id);
          return Arr.map(rows, (row): ScoredQualityItem => ({
            questionId: row.question_id,
            sample: row.sample,
            status: row.status,
          }));
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const putItem = Effect.fn('QualityRunsRepo.putItem')(function* (runId: number, item: QualityItem) {
        yield* sql`INSERT INTO quality_items(run_id, question_id, sample, status, extracted, expected, tokens,
              duration_ms, content)
            VALUES (${runId}, ${item.questionId}, ${item.sample}, ${item.status}, ${item.extracted}, ${item.expected},
              ${item.tokens}, ${item.durationMs}, ${item.content})
            ON CONFLICT(run_id, question_id, sample) DO UPDATE SET status = excluded.status,
              extracted = excluded.extracted, expected = excluded.expected, tokens = excluded.tokens,
              duration_ms = excluded.duration_ms, content = excluded.content`;
      }, Effect.orDie);

      const setStatus = Effect.fn('QualityRunsRepo.setStatus')(
        function* (
          id: number,
          status: QualityRunStatus,
          options: {
            readonly error?: RunError | null;
            readonly datasetVersion?: string;
            readonly totalItems?: number;
            readonly startedAt?: number;
            readonly finishedAt?: number | null;
            readonly pausedMs?: number;
          } = {},
        ) {
          const errorJson =
            options.error === undefined || options.error === null ? options.error : yield* encodeError(options.error);
          yield* sql`UPDATE quality_runs SET ${sql.update({
            status,
            ...(errorJson === undefined ? {} : { error_json: errorJson }),
            ...(options.datasetVersion === undefined ? {} : { dataset_version: options.datasetVersion }),
            ...(options.totalItems === undefined ? {} : { total_items: options.totalItems }),
            ...(options.startedAt === undefined ? {} : { started_at: options.startedAt }),
            ...(options.finishedAt === undefined ? {} : { finished_at: options.finishedAt }),
            ...(options.pausedMs === undefined ? {} : { paused_ms: options.pausedMs }),
          })} WHERE id = ${id}`;
          return yield* byId(id);
        },
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
      );

      const remove = Effect.fn('QualityRunsRepo.delete')(function* (id: number) {
        const gone = yield* sql`DELETE FROM quality_runs WHERE id = ${id} RETURNING id`;
        return Arr.isReadonlyArrayNonEmpty(gone);
      }, Effect.orDie);

      const stopOrphans = Effect.gen(function* () {
        const error = yield* encodeError(INTERRUPTED);
        const rows =
          yield* sql`UPDATE quality_runs SET status = 'interrupted', error_json = COALESCE(error_json, ${error})
          WHERE status IN ('preparing', 'running') RETURNING id`;
        return rows.length;
      }).pipe(Effect.orDie, Effect.withSpan('QualityRunsRepo.stopOrphans'));

      return QualityRunsRepo.of({
        create,
        get,
        list,
        items,
        outcomes,
        questionItems,
        scoredItems,
        putItem,
        setStatus,
        latestDone,
        delete: remove,
        stopOrphans,
      });
    }),
  );
}
