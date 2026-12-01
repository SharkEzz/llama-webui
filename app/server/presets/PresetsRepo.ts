import { Array as Arr, Clock, Context, Effect, Layer, Option, Schema } from 'effect';
import { SqlClient, SqlSchema } from 'effect/sql';

/** Where a stored preset comes from: written here, or imported from a file. */
export const StoredOrigin = Schema.Literals(['local', 'file']);
export type StoredOrigin = typeof StoredOrigin.Type;

/** A row of `tuning_presets`. */
const Row = Schema.Struct({
  id: Schema.Int,
  slug: Schema.String,
  name: Schema.String,
  source: Schema.String,
  origin: StoredOrigin,
  created_at: Schema.Int,
  updated_at: Schema.Int,
});

/** A preset made or imported here, as stored. */
export interface StoredPreset {
  readonly slug: string;
  readonly name: string;
  readonly source: string;
  readonly origin: StoredOrigin;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const fromRow = (row: typeof Row.Type): StoredPreset => ({
  slug: row.slug,
  name: row.name,
  source: row.source,
  origin: row.origin,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * The tuning presets made or imported here, in the `tuning_presets` table: the SQL only. The rules (names, slugs, the
 * allow-list) are those of `Presets`, which runs these in its transactions. A failed statement is a defect.
 */
export class PresetsRepo extends Context.Service<
  PresetsRepo,
  {
    /** Every stored preset, by name whatever the case. */
    readonly list: Effect.Effect<ReadonlyArray<StoredPreset>>;
    readonly find: (slug: string) => Effect.Effect<Option.Option<StoredPreset>>;
    readonly insert: (preset: {
      readonly slug: string;
      readonly name: string;
      readonly source: string;
      readonly origin: StoredOrigin;
    }) => Effect.Effect<StoredPreset>;
    /** A new name and source; the slug, the origin and `createdAt` stay, `updatedAt` moves. */
    readonly update: (change: {
      readonly slug: string;
      readonly name: string;
      readonly source: string;
    }) => Effect.Effect<StoredPreset>;
    readonly remove: (slug: string) => Effect.Effect<void>;
  }
>()('@llama-webui/app/server/presets/PresetsRepo') {
  static readonly layer: Layer.Layer<PresetsRepo, never, SqlClient.SqlClient> = Layer.effect(
    PresetsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const findAll = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Row,
        execute: () => sql`SELECT * FROM tuning_presets ORDER BY name COLLATE NOCASE, id`,
      });
      const findBySlug = SqlSchema.findAll({
        Request: Schema.String,
        Result: Row,
        execute: (slug) => sql`SELECT * FROM tuning_presets WHERE slug = ${slug}`,
      });
      const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

      /** The one row a write returned. */
      const single = (rows: ReadonlyArray<unknown>) =>
        decodeRows(rows).pipe(
          Effect.flatMap((decoded) =>
            Arr.match(decoded, {
              onEmpty: () => Effect.die('the write returned no row'),
              onNonEmpty: (all) => Effect.succeed(fromRow(Arr.headNonEmpty(all))),
            }),
          ),
        );

      const list = findAll().pipe(Effect.map(Arr.map(fromRow)), Effect.orDie, Effect.withSpan('PresetsRepo.list'));

      const find = Effect.fn('PresetsRepo.find')(function* (slug: string) {
        const rows = yield* findBySlug(slug).pipe(Effect.orDie);
        return Option.map(Arr.head(rows), fromRow);
      });

      const insert = Effect.fn('PresetsRepo.insert')(function* (preset: {
        readonly slug: string;
        readonly name: string;
        readonly source: string;
        readonly origin: StoredOrigin;
      }) {
        const now = yield* Clock.currentTimeMillis;
        const rows = yield* sql`INSERT INTO tuning_presets ${sql.insert({
          ...preset,
          created_at: now,
          updated_at: now,
        })} RETURNING *`.pipe(Effect.orDie);
        return yield* single(rows).pipe(Effect.orDie);
      });

      const update = Effect.fn('PresetsRepo.update')(function* (change: {
        readonly slug: string;
        readonly name: string;
        readonly source: string;
      }) {
        const now = yield* Clock.currentTimeMillis;
        const rows = yield* sql`UPDATE tuning_presets SET ${sql.update({
          name: change.name,
          source: change.source,
          updated_at: now,
        })} WHERE slug = ${change.slug} RETURNING *`.pipe(Effect.orDie);
        return yield* single(rows).pipe(Effect.orDie);
      });

      const remove = Effect.fn('PresetsRepo.remove')(function* (slug: string) {
        yield* sql`DELETE FROM tuning_presets WHERE slug = ${slug}`.pipe(Effect.orDie);
      });

      return PresetsRepo.of({ list, find, insert, update, remove });
    }),
  );
}
