import { Array as Arr, Context, Effect, Layer, Schema } from 'effect';
import { SqlClient, SqlSchema } from 'effect/sql';

/** Where a file of the models folder comes from: the file of a Hugging Face repository it was checked to be. */
export interface ModelSource {
  /** Absolute path of the file. */
  readonly path: string;
  readonly repo: string;
  /** The commit it was downloaded at; null when its content is known but is of no commit the app knows. */
  readonly revision: string | null;
  /** Its path in the repository. */
  readonly repoPath: string;
  readonly size: number;
  /** Its sha256; null for a file the Hub gives none for. */
  readonly sha256: string | null;
  /** Its modification time when it was recorded (ms); null for a row made from the download queue by migration 21. */
  readonly mtime: number | null;
  /** When it was downloaded (ms). */
  readonly downloadedAt: number;
}

const Row = Schema.Struct({
  path: Schema.String,
  repo: Schema.String,
  revision: Schema.NullOr(Schema.String),
  repo_path: Schema.String,
  size: Schema.Int,
  sha256: Schema.NullOr(Schema.String),
  mtime: Schema.NullOr(Schema.Int),
  downloaded_at: Schema.Int,
});

/**
 * The origin of the downloaded files, one row per file, in the `model_sources` table: written when a download puts a
 * file in place, kept when the finished downloads are cleared from the queue. A row says what the file was then: the
 * reader compares its size and modification time with the file's.
 */
export class ModelSourcesRepo extends Context.Service<
  ModelSourcesRepo,
  {
    readonly all: Effect.Effect<ReadonlyArray<ModelSource>>;
    /** Writes (or replaces) the origin of `source.path`. */
    readonly put: (source: ModelSource) => Effect.Effect<void>;
    /** Forgets the origin of files deleted on purpose. */
    readonly forget: (paths: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()('@llama-webui/app/server/models/ModelSourcesRepo') {
  static readonly layer: Layer.Layer<ModelSourcesRepo, never, SqlClient.SqlClient> = Layer.effect(
    ModelSourcesRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const findAll = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Row,
        execute: () => sql`SELECT * FROM model_sources ORDER BY path`,
      });

      const all = findAll().pipe(
        Effect.map(
          Arr.map((row): ModelSource => ({
            path: row.path,
            repo: row.repo,
            revision: row.revision,
            repoPath: row.repo_path,
            size: row.size,
            sha256: row.sha256,
            mtime: row.mtime,
            downloadedAt: row.downloaded_at,
          })),
        ),
        Effect.orDie,
        Effect.withSpan('ModelSourcesRepo.all'),
      );

      const put = Effect.fn('ModelSourcesRepo.put')(function* (source: ModelSource) {
        yield* sql`INSERT OR REPLACE INTO model_sources ${sql.insert({
          path: source.path,
          repo: source.repo,
          revision: source.revision,
          repo_path: source.repoPath,
          size: source.size,
          sha256: source.sha256,
          mtime: source.mtime,
          downloaded_at: source.downloadedAt,
        })}`;
      }, Effect.orDie);

      const forget = Effect.fn('ModelSourcesRepo.forget')(function* (paths: ReadonlyArray<string>) {
        if (Arr.isReadonlyArrayNonEmpty(paths)) yield* sql`DELETE FROM model_sources WHERE ${sql.in('path', paths)}`;
      }, Effect.orDie);

      return ModelSourcesRepo.of({ all, put, forget });
    }),
  );
}
