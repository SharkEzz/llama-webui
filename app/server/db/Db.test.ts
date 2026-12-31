import { NodeServices } from '@effect/platform-node';
import { SqliteClient } from '@effect/sql-sqlite-node';
import { assert, layer } from '@effect/vitest';
import { Array as Arr, Context, Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect';
import { SqlClient, SqlSchema } from 'effect/sql';
import { AppConfig } from '../config/AppConfig.ts';
import * as Db from './Db.ts';
import { rebuild } from './migrations.ts';
import { IdRow } from './rows.ts';

/** A copy of a fixture of `fixtures/` in a temporary folder (never the fixture itself), or a new file's path. */
const tempFile = Effect.fn('tempFile')(function* (fixture?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-db-' });
  const file = path.join(dir, 'llama-webui.sqlite');
  if (fixture !== undefined) yield* fs.copyFile(path.join(import.meta.dirname, 'fixtures', fixture), file);
  return file;
});

/** `f` on the SqlClient of `client`, closed after. */
const using = <A, E, E2, R>(
  client: Layer.Layer<SqlClient.SqlClient, E2, R>,
  f: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>,
) => Layer.build(client).pipe(Effect.map(Context.get(SqlClient.SqlClient)), Effect.flatMap(f), Effect.scoped);

/** `f` on `filename` opened by the app. */
const withDb = <A, E>(filename: string, f: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  using(Db.layerAt(filename), f);

/** `f` on `filename` opened as it is: no migration, nothing recognised. */
const withRaw = <A, E>(filename: string, f: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  using(SqliteClient.layer({ filename }), f);

const schemaOf = (sql: SqlClient.SqlClient) =>
  sql`SELECT type, name, sql FROM sqlite_schema WHERE name != 'effect_sql_migrations' ORDER BY name`;

const rowsOf = (sql: SqlClient.SqlClient) =>
  Effect.all({
    settings: sql`SELECT * FROM settings ORDER BY key`,
    profiles: sql`SELECT * FROM profiles ORDER BY id`,
    conversations: sql`SELECT * FROM conversations ORDER BY id`,
    messages: sql`SELECT * FROM messages ORDER BY id`,
  });

const countsOf = (sql: SqlClient.SqlClient) =>
  Effect.all({
    migrations: sql`SELECT count(*) AS n FROM effect_sql_migrations`,
    schema: sql`SELECT count(*) AS n FROM sqlite_schema`,
  });

/** Inserts a profile with `args` (JSON) and gives its id. */
const insertProfile = (sql: SqlClient.SqlClient, name: string, args = '[]') =>
  SqlSchema.findOne({
    Request: Schema.Void,
    Result: IdRow,
    execute: () => sql`INSERT INTO profiles(name, model_path, args_json, env_json, source, created_at, updated_at)
      VALUES (${name}, ${`/m/${name}.gguf`}, ${args}, '{}', 'ui', 1, 1) RETURNING id`,
  })().pipe(Effect.map((row) => row.id));

layer(NodeServices.layer)('Db', (it) => {
  it.effect('a new database and a database of the Nitro server brought up to date have the same schema', () =>
    Effect.gen(function* () {
      const old = yield* tempFile('legacy-v17.sqlite');
      const legacy = yield* withDb(old, schemaOf);
      const file = yield* tempFile();
      const fresh = yield* withDb(file, schemaOf);
      assert.deepStrictEqual(fresh, legacy);
    }),
  );

  it.effect('a database of the Nitro server is recognised: nothing is replayed and its rows are intact', () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v17.sqlite');
      const before = yield* withRaw(file, rowsOf);
      const after = yield* withDb(file, (sql) =>
        Effect.all({ rows: rowsOf(sql), migrations: sql`SELECT migration_id, name FROM effect_sql_migrations` }),
      );
      assert.strictEqual(after.migrations.length, 26);
      assert.deepStrictEqual(after.migrations[16], { migration_id: 17, name: 'profiles_autoincrement' });
      assert.deepStrictEqual(after.migrations[17], { migration_id: 18, name: 'profiles_draft' });
      assert.deepStrictEqual(after.migrations[18], { migration_id: 19, name: 'quality' });
      assert.deepStrictEqual(after.migrations[19], { migration_id: 20, name: 'quality_paused' });
      assert.deepStrictEqual(after.migrations[20], { migration_id: 21, name: 'model_sources' });
      assert.deepStrictEqual(after.migrations[22], { migration_id: 23, name: 'model_cache_quant' });
      assert.deepStrictEqual(after.migrations[23], { migration_id: 24, name: 'download_parts' });
      assert.deepStrictEqual(after.migrations[24], { migration_id: 25, name: 'model_cache_heads' });
      assert.deepStrictEqual(after.migrations[25], { migration_id: 26, name: 'chat_autoincrement' });
      // Migration 18 adds two columns to each profile, NULL when its arguments hold no draft flag.
      assert.deepStrictEqual(after.rows, {
        ...before,
        profiles: Arr.map(before.profiles, (profile) => ({ ...profile, draft_path: null, spec_type: null })),
      });
      assert.strictEqual(before.profiles.length, 2);
      assert.strictEqual(before.messages.length, 2);
    }),
  );

  it.effect('an older database is brought up to date: profiles keep their ids and every link to them (#38)', () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v16.sqlite');
      yield* withDb(file, (sql) =>
        Effect.gen(function* () {
          const version = yield* sql`SELECT version FROM schema_version`;
          assert.deepStrictEqual(version, [{ version: 26 }]);
          const profiles = yield* sql`SELECT id, name FROM profiles ORDER BY id`;
          assert.deepStrictEqual(profiles, [
            { id: 3, name: 'a' },
            { id: 7, name: 'b' },
            { id: 8, name: 'c' },
            { id: 9, name: 'e' },
          ]);
          const conversations = yield* sql`SELECT profile_id p FROM conversations`;
          assert.deepStrictEqual(conversations, [{ p: 7 }]);
          const sweeps = yield* sql`SELECT profile_id p FROM sweeps`;
          assert.deepStrictEqual(sweeps, [{ p: 3 }]);
          const runs = yield* sql`SELECT profile_id p FROM bench_runs`;
          assert.deepStrictEqual(runs, [{ p: 7 }]);
          const fk = yield* sql`PRAGMA foreign_keys`;
          assert.deepStrictEqual(fk, [{ foreign_keys: 1 }]);
          const violations = yield* sql`PRAGMA foreign_key_check`;
          assert.deepStrictEqual(violations, []);

          // The links still follow the profile: deleting it empties them, and its id is not reused.
          yield* sql`DELETE FROM profiles WHERE id = 7`;
          const emptied = yield* sql`SELECT profile_id p FROM conversations`;
          assert.deepStrictEqual(emptied, [{ p: null }]);
          const next = yield* insertProfile(sql, 'f');
          assert.strictEqual(next, 10);
        }),
      );
    }),
  );

  it.effect("a deleted profile's id is never given to a new profile (#38)", () =>
    Effect.gen(function* () {
      const file = yield* tempFile();
      yield* withDb(file, (sql) =>
        Effect.gen(function* () {
          yield* insertProfile(sql, 'a');
          const b = yield* insertProfile(sql, 'b');
          yield* sql`DELETE FROM profiles WHERE id = ${b}`;
          const c = yield* insertProfile(sql, 'c');
          assert.isAbove(c, b);
        }),
      );
    }),
  );

  it.effect('foreign keys are on once the database is open', () =>
    Effect.gen(function* () {
      const file = yield* tempFile();
      yield* withDb(file, (sql) =>
        Effect.gen(function* () {
          const fk = yield* sql`PRAGMA foreign_keys`;
          assert.deepStrictEqual(fk, [{ foreign_keys: 1 }]);
          const error = yield* sql`INSERT INTO messages(conversation_id, role, content, status, created_at)
            VALUES (999, 'user', 'x', 'done', 1)`.pipe(Effect.flip);
          assert.strictEqual(error.reason._tag, 'ConstraintError');
          assert.match(String(error.reason.cause), /FOREIGN KEY constraint failed/);
        }),
      );
    }),
  );

  it.effect('the database still opens with the Nitro server', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-db-' });
      // A data directory that does not exist yet: opening creates it.
      const dataDir = path.join(root, 'a', 'llama-webui');
      const config = Layer.succeed(AppConfig, { host: '127.0.0.1', port: 1, dataDir, dev: false, devToolsUrl: '' });
      yield* using(Db.layer.pipe(Layer.provide(config)), () => Effect.void);
      const version = yield* withRaw(
        path.join(dataDir, 'llama-webui.sqlite'),
        (sql) => sql`SELECT version FROM schema_version`,
      );
      assert.deepStrictEqual(version, [{ version: 26 }]);
    }),
  );

  it.effect("a profile's draft flags move from its arguments to its fields (#174)", () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v17.sqlite');
      const before = [
        '["-c","4096","-md","a.gguf","--spec-type","draft-mtp","--model-draft=b.gguf","--spec-type=ngram-mod","-ngl","99"]',
        '["--spec-draft-model","c.gguf"]',
        '["-c","8192","-md"]',
        '["--jinja"]',
      ];
      const ids = yield* withRaw(file, (sql) =>
        Effect.forEach(before, (args, i) => insertProfile(sql, `draft ${i}`, args)),
      );
      const after = yield* withDb(file, (sql) =>
        Effect.forEach(ids, (id) =>
          sql`SELECT args_json, draft_path, spec_type FROM profiles WHERE id = ${id}`.pipe(Effect.map((r) => r[0])),
        ),
      );
      assert.deepStrictEqual(after, [
        { args_json: '["-c","4096","-ngl","99"]', draft_path: 'b.gguf', spec_type: 'draft-mtp,ngram-mod' },
        { args_json: '[]', draft_path: 'c.gguf', spec_type: null },
        { args_json: '["-c","8192","-md"]', draft_path: null, spec_type: null },
        { args_json: '["--jinja"]', draft_path: null, spec_type: null },
      ]);
    }),
  );

  it.effect('migration 18 leaves a profile whose arguments are not JSON text as it is (#205)', () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v17.sqlite');
      yield* withRaw(
        file,
        (sql) => sql`INSERT INTO profiles(name, model_path, args_json, env_json, source, created_at, updated_at)
          VALUES ('blob', '/m/blob.gguf', X'5b5d', '{}', 'ui', 1, 1)`,
      );
      const after = yield* withDb(
        file,
        (sql) => sql`SELECT typeof(args_json) AS type, draft_path FROM profiles WHERE name = 'blob'`,
      );
      assert.deepStrictEqual(after, [{ type: 'blob', draft_path: null }]);
    }),
  );

  it.effect('a database of the Nitro server whose schema version is not a number does not open (#205)', () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v17.sqlite');
      yield* withRaw(file, (sql) => sql`UPDATE schema_version SET version = 'seventeen'`);
      const opened = yield* Effect.exit(withDb(file, (sql) => sql`SELECT 1`));
      assert.isTrue(Exit.isFailure(opened));
      // Nothing was recorded: the migrator would have replayed every migration over the Nitro server's tables.
      const migrations = yield* withRaw(
        file,
        (sql) => sql`SELECT count(*) AS n FROM sqlite_schema WHERE name = 'effect_sql_migrations'`,
      );
      assert.deepStrictEqual(migrations, [{ n: 0 }]);
    }),
  );

  it.effect("a deleted conversation's id is never given to a new one", () =>
    Effect.gen(function* () {
      const file = yield* tempFile('legacy-v17.sqlite');
      const ids = yield* withDb(file, (sql) =>
        Effect.gen(function* () {
          const add = sql`INSERT INTO conversations(title, sampling_json, system_prompt, created_at, updated_at)
            VALUES ('t', '{}', '', 1, 1) RETURNING id`;
          const first = yield* add;
          yield* sql`DELETE FROM conversations`;
          const left = yield* sql`SELECT count(*) AS n FROM messages`;
          assert.deepStrictEqual(left, [{ n: 0 }]);
          const second = yield* add;
          return [Number(first[0]?.id), Number(second[0]?.id)] as const;
        }),
      );
      assert.strictEqual(ids[1], ids[0] + 1);
    }),
  );

  it.effect('opening twice runs nothing the second time', () =>
    Effect.gen(function* () {
      const file = yield* tempFile();
      const first = yield* withDb(file, countsOf);
      const second = yield* withDb(file, countsOf);
      assert.deepStrictEqual(second, first);
      assert.deepStrictEqual(first.migrations, [{ n: 26 }]);
    }),
  );

  it.effect('a number bound to an INTEGER column is stored as an integer, a boolean as 1 or 0', () =>
    Effect.gen(function* () {
      const file = yield* tempFile();
      yield* withDb(file, (sql) =>
        Effect.gen(function* () {
          yield* sql`CREATE TEMP TABLE t(n INTEGER, b INTEGER, u)`;
          yield* sql`INSERT INTO t(n, b, u) VALUES (${3}, ${true}, ${3})`;
          const types = yield* sql`SELECT typeof(n) n, typeof(b) b, typeof(u) u, b AS v FROM t`;
          assert.deepStrictEqual(types, [{ n: 'integer', b: 'integer', u: 'real', v: 1 }]);
        }),
      );
    }),
  );

  it.effect('a table rebuild that breaks a link fails and is rolled back; a link already broken is not its fault', () =>
    Effect.gen(function* () {
      const file = yield* tempFile();
      yield* withRaw(file, (sql) =>
        Effect.gen(function* () {
          const run = (version: number, sqls: ReadonlyArray<string>) =>
            sql.withTransaction(rebuild({ version, sqls })).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          // As `Db` sets them around the migrator.
          yield* sql`PRAGMA foreign_keys = OFF`;
          yield* sql`CREATE TABLE parent(id INTEGER PRIMARY KEY)`;
          yield* sql`CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id))`;
          yield* sql`INSERT INTO parent(id) VALUES (1)`;
          // Child 2 points to no row before any rebuild.
          yield* sql`INSERT INTO child(id, parent_id) VALUES (1, 1), (2, 99)`;

          yield* run(1, ['UPDATE child SET parent_id = 1 WHERE id = 1']);

          const error = yield* run(2, ['DELETE FROM parent']).pipe(Effect.flip);
          assert.strictEqual(error._tag, 'BrokenForeignKeys');
          assert.strictEqual(error.message, 'migration 2: broken foreign keys (child:1:0)');
          const parents = yield* sql`SELECT id FROM parent`;
          assert.deepStrictEqual(parents, [{ id: 1 }]);
        }),
      );
    }),
  );
});
