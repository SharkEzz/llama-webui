import { NodeServices } from '@effect/platform-node';
import { SqliteClient } from '@effect/sql-sqlite-node';
import { assert, layer } from '@effect/vitest';
import { Array as Arr, Context, Effect, Layer, Record as Rec, String as Str } from 'effect';
import { SqlClient } from 'effect/sql';
import * as Db from '../db/Db.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { type ModelSource, ModelSourcesRepo } from './ModelSourcesRepo.ts';

const SHA = Str.repeat(40)('a');

const source = (path: string, more: Partial<ModelSource> = {}): ModelSource => ({
  path,
  repo: 'o/r',
  revision: SHA,
  repoPath: 'm.gguf',
  size: 10,
  sha256: 'abc',
  mtime: 5,
  downloadedAt: 6,
  ...more,
});

layer(NodeServices.layer)('ModelSourcesRepo', (it) => {
  it.effect('puts, replaces and forgets the origin of a file', () =>
    Effect.gen(function* () {
      const repo = yield* Layer.build(ModelSourcesRepo.layer.pipe(Layer.provide(Db.layerAt(':memory:')))).pipe(
        Effect.map(Context.get(ModelSourcesRepo)),
      );
      yield* repo.put(source('/m/a.gguf'));
      yield* repo.put(source('/m/b.gguf', { revision: null, sha256: null, mtime: null }));
      const newer = source('/m/a.gguf', { sha256: 'def', downloadedAt: 9 });
      yield* repo.put(newer);
      const all = yield* repo.all;
      assert.deepStrictEqual(all, [newer, source('/m/b.gguf', { revision: null, sha256: null, mtime: null })]);
      yield* repo.forget([]);
      yield* repo.forget(['/m/a.gguf', '/m/none.gguf']);
      const left = yield* repo.all;
      assert.deepStrictEqual(
        Arr.map(left, (row) => row.path),
        ['/m/b.gguf'],
      );
    }).pipe(Effect.scoped),
  );

  it.effect('migration 21 takes the origin of the finished downloads, the last one of a path winning', () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(SqliteClient.layer({ filename: ':memory:' }));
      const sql = Context.get(context, SqlClient.SqlClient);
      const run = Effect.gen(function* () {
        const migrations = Rec.values(MIGRATIONS);
        for (const migration of Arr.take(migrations, 20)) yield* migration;
        const add = (revision: string, files: string, status: string, finishedAt: number | null) =>
          sql`INSERT INTO downloads(repo, revision, variant_key, name, kind, dir, files_json, status, total_bytes, created_at, finished_at)
            VALUES ('o/r', ${revision}, 'Q/m.gguf', 'm', 'model', '/m/o/r', ${files}, ${status}, 1, 1, ${finishedAt})`;
        yield* add('old', '[{"path":"Q/m.gguf","size":3,"sha256":"one","done":true}]', 'done', 100);
        yield* add(
          'new',
          '[{"path":"Q/m.gguf","size":4,"sha256":"two","done":true},{"path":"n.gguf","size":5,"sha256":null,"done":true}]',
          'done',
          200,
        );
        yield* add('new', '[{"path":"failed.gguf","size":4,"sha256":"two","done":true}]', 'error', 300);
        // Rows no version of the app wrote: left out, they do not stop the start.
        yield* add('new', 'not json', 'done', 400);
        yield* add('new', '[1,{"size":4}]', 'done', 500);
        for (const migration of Arr.drop(migrations, 20)) yield* migration;
      });
      yield* Effect.provideContext(run, context);
      const rows = yield* sql`SELECT * FROM model_sources ORDER BY path`;
      const row = { repo: 'o/r', revision: 'new', mtime: null, downloaded_at: 200 };
      assert.deepStrictEqual(rows, [
        { ...row, path: '/m/o/r/Q/m.gguf', repo_path: 'Q/m.gguf', size: 4, sha256: 'two' },
        { ...row, path: '/m/o/r/n.gguf', repo_path: 'n.gguf', size: 5, sha256: null },
      ]);
    }).pipe(Effect.scoped),
  );
});
