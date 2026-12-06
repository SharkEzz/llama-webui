import { assert, describe, it } from '@effect/vitest';
import { type QualityItem, wilson } from '@llama-webui/shared';
import { Array as Arr, Effect, Layer, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import * as Db from '../db/Db.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { type NewQualityRun, QualityRunsRepo } from './QualityRunsRepo.ts';

const Fresh = Layer.mergeAll(QualityRunsRepo.layer, ProfilesRepo.layer).pipe(
  Layer.provideMerge(Db.layerAt(':memory:')),
);

/** `test` on its own new database. */
const fresh = <A, E>(test: Effect.Effect<A, E, QualityRunsRepo | ProfilesRepo | SqlClient.SqlClient>) =>
  Layer.build(Fresh).pipe(
    Effect.flatMap((context) => Effect.provideContext(test, context)),
    Effect.scoped,
  );

const newRun = (fields: Partial<NewQualityRun> = {}): NewQualityRun => ({
  benchmark: 'gpqa-diamond',
  size: 50,
  samples: 1,
  concurrency: 4,
  sampling: { maxTokens: 1024, temperature: 0 },
  server: {
    profileId: null,
    profileName: null,
    command: 'llama-server -m /m/a.gguf',
    modelPath: '/m/a.gguf',
    props: { n_ctx: 4096 },
  },
  modelPath: '/m/a.gguf',
  profileId: null,
  datasetVersion: '',
  promptVersion: 1,
  totalItems: 50,
  ...fields,
});

const item = (questionId: string, status: QualityItem['status'], fields: Partial<QualityItem> = {}): QualityItem => ({
  questionId,
  sample: 0,
  status,
  extracted: status === 'error' ? null : 'A',
  expected: 'A',
  tokens: 100,
  durationMs: 1000,
  content: `Answer: ${questionId}`,
  ...fields,
});

describe('QualityRunsRepo', () => {
  it.effect('a new run is preparing, with no item, no score and its planned total', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const created = yield* repo.create(newRun());
        assert.strictEqual(created.status, 'preparing');
        assert.deepStrictEqual(created.counts, {
          total: 50,
          done: 0,
          correct: 0,
          wrong: 0,
          unparsed: 0,
          truncated: 0,
          error: 0,
        });
        assert.deepStrictEqual([created.score, created.low, created.high, created.tokens], [null, null, null, 0]);
        assert.deepStrictEqual(created.sampling, { maxTokens: 1024, temperature: 0 });
        assert.deepStrictEqual([created.error, created.startedAt, created.finishedAt], [null, null, null]);
        const got = yield* repo.get(created.id);
        assert.deepStrictEqual(got, Option.some(created));
        const missing = yield* repo.get(created.id + 1);
        assert.isTrue(Option.isNone(missing));
      }),
    ),
  );

  it.effect('the counts, the score with its Wilson interval and the tokens come from the items', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const run = yield* repo.create(newRun());
        yield* repo.putItem(run.id, item('q1', 'correct'));
        yield* repo.putItem(run.id, item('q2', 'wrong', { extracted: 'B', tokens: null }));
        yield* repo.putItem(run.id, item('q3', 'error', { tokens: 7, content: '' }));
        const got = yield* repo.get(run.id);
        assert(Option.isSome(got));
        assert.deepStrictEqual(got.value.counts, {
          total: 50,
          done: 3,
          correct: 1,
          wrong: 1,
          unparsed: 0,
          truncated: 0,
          error: 1,
        });
        const { low, high } = wilson(1, 2);
        assert.deepStrictEqual([got.value.score, got.value.low, got.value.high], [0.5, low, high]);
        assert.strictEqual(got.value.tokens, 107);
        const items = yield* repo.items(run.id);
        assert.deepStrictEqual(items, [
          item('q1', 'correct'),
          item('q2', 'wrong', { extracted: 'B', tokens: null }),
          item('q3', 'error', { tokens: 7, content: '' }),
        ]);
        // Without the replies: the question, the sample and the outcome, in write order.
        yield* repo.putItem(run.id, item('q1', 'wrong', { sample: 1 }));
        const scored = yield* repo.scoredItems(run.id);
        assert.deepStrictEqual(scored, [
          { questionId: 'q1', sample: 0, status: 'correct' },
          { questionId: 'q2', sample: 0, status: 'wrong' },
          { questionId: 'q3', sample: 0, status: 'error' },
          { questionId: 'q1', sample: 1, status: 'wrong' },
        ]);
      }),
    ),
  );

  it.effect('unparsed and truncated items are counted apart and in wrong', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const run = yield* repo.create(newRun());
        yield* repo.putItem(run.id, item('q1', 'unparsed', { extracted: null }));
        yield* repo.putItem(run.id, item('q2', 'truncated', { extracted: null }));
        yield* repo.putItem(run.id, item('q3', 'wrong'));
        const got = yield* repo.get(run.id);
        assert(Option.isSome(got));
        assert.deepStrictEqual(got.value.counts, {
          total: 50,
          done: 3,
          correct: 0,
          wrong: 3,
          unparsed: 1,
          truncated: 1,
          error: 0,
        });
        assert.strictEqual(got.value.score, 0);
      }),
    ),
  );

  it.effect('putItem twice on one question and sample keeps the second', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const run = yield* repo.create(newRun());
        yield* repo.putItem(run.id, item('q1', 'error', { tokens: null, content: 'timed out' }));
        yield* repo.putItem(run.id, item('q1', 'correct'));
        yield* repo.putItem(run.id, item('q1', 'wrong', { sample: 1 }));
        const items = yield* repo.items(run.id);
        assert.deepStrictEqual(items, [item('q1', 'correct'), item('q1', 'wrong', { sample: 1 })]);
      }),
    ),
  );

  it.effect('setStatus sets the status, the error, the dataset version and the times', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const run = yield* repo.create(newRun());
        const running = yield* repo.setStatus(run.id, 'running', { datasetVersion: 'abc123', startedAt: 5 });
        assert.deepStrictEqual(
          [running.status, running.datasetVersion, running.startedAt, running.finishedAt],
          ['running', 'abc123', 5, null],
        );
        const failed = yield* repo.setStatus(run.id, 'failed', {
          error: { tag: 'HfGated', message: 'gated' },
          finishedAt: 9,
        });
        assert.deepStrictEqual(
          [failed.status, failed.error, failed.datasetVersion, failed.startedAt, failed.finishedAt],
          ['failed', { tag: 'HfGated', message: 'gated' }, 'abc123', 5, 9],
        );
        const resumed = yield* repo.setStatus(run.id, 'running', { error: null, finishedAt: null });
        assert.deepStrictEqual([resumed.error, resumed.finishedAt], [null, null]);
      }),
    ),
  );

  it.effect('setStatus corrects the number of items planned once the dataset is known', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const run = yield* repo.create(newRun({ size: 50, samples: 2, totalItems: 100 }));
        const running = yield* repo.setStatus(run.id, 'running', { totalItems: 60 });
        assert.strictEqual(running.counts.total, 60);
        const done = yield* repo.setStatus(run.id, 'done', { finishedAt: 9 });
        assert.strictEqual(done.counts.total, 60);
      }),
    ),
  );

  it.effect('list gives every run, the newest first', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const a = yield* repo.create(newRun());
        const b = yield* repo.create(newRun({ benchmark: 'mmlu-pro', size: 200, totalItems: 200 }));
        const all = yield* repo.list;
        assert.deepStrictEqual(
          Arr.map(all, (r) => [r.id, r.benchmark, r.counts.total]),
          [
            [b.id, 'mmlu-pro', 200],
            [a.id, 'gpqa-diamond', 50],
          ],
        );
      }),
    ),
  );

  it.effect('latestDone: the newest done run of the benchmark on the model that answered, with its active time', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const done = Effect.fnUntraced(function* (
          fields: Partial<NewQualityRun>,
          items: ReadonlyArray<QualityItem>,
          status: 'done' | 'failed' = 'done',
        ) {
          const run = yield* repo.create(newRun(fields));
          for (const one of items) yield* repo.putItem(run.id, one);
          yield* repo.setStatus(run.id, status, { startedAt: 0, finishedAt: 1_000_000 });
          return run.id;
        });
        const none = yield* repo.latestDone('gpqa-diamond', '/m/a.gguf');
        assert.isTrue(Option.isNone(none));
        const older = yield* done({}, [item('q1', 'correct')]);
        // The newest done one: its active time counts the answered items only (the error's 9 s are not).
        const newest = yield* done({}, [
          item('q1', 'correct', { durationMs: 2000 }),
          item('q2', 'wrong', { durationMs: 3000 }),
          item('q3', 'error', { tokens: null, durationMs: 9000 }),
        ]);
        // Newer, but failed, of another benchmark or model, or with no answer: not read.
        yield* done({}, [item('q1', 'correct')], 'failed');
        yield* done({ benchmark: 'mmlu-pro', size: 200, totalItems: 200 }, [item('q1', 'correct')]);
        yield* done({ modelPath: '/m/b.gguf' }, [item('q1', 'correct')]);
        yield* done({}, [item('q1', 'error', { tokens: null })]);
        yield* done({}, []);
        const latest = yield* repo.latestDone('gpqa-diamond', '/m/a.gguf');
        assert.isTrue(Option.isSome(latest));
        const found = Option.getOrThrow(latest);
        assert.deepStrictEqual([found.run.id, found.run.tokens, found.activeMs], [newest, 200, 5000]);
        assert.notStrictEqual(found.run.id, older);
      }),
    ),
  );

  it.effect('delete removes the run and its items', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const sql = yield* SqlClient.SqlClient;
        const run = yield* repo.create(newRun());
        yield* repo.putItem(run.id, item('q1', 'correct'));
        const deleted = yield* repo.delete(run.id);
        assert.isTrue(deleted);
        const again = yield* repo.delete(run.id);
        assert.isFalse(again);
        const left = yield* sql`SELECT count(*) AS n FROM quality_items`;
        assert.deepStrictEqual(left, [{ n: 0 }]);
        const got = yield* repo.get(run.id);
        assert.isTrue(Option.isNone(got));
      }),
    ),
  );

  it.effect('stopOrphans turns the running and preparing runs interrupted, keeping an error they already had', () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const preparing = yield* repo.create(newRun());
        const running = yield* repo.create(newRun());
        yield* repo.setStatus(running.id, 'running', { startedAt: 1 });
        const done = yield* repo.create(newRun());
        yield* repo.setStatus(done.id, 'done', { finishedAt: 2 });
        const explained = yield* repo.create(newRun());
        const reason = { tag: 'Interrupted', message: 'llama-server stopped during the run' };
        yield* repo.setStatus(explained.id, 'running', { startedAt: 3, error: reason });
        const stopped = yield* repo.stopOrphans;
        assert.strictEqual(stopped, 3);
        const kept = yield* repo.get(explained.id);
        assert(Option.isSome(kept));
        assert.deepStrictEqual([kept.value.status, kept.value.error], ['interrupted', reason]);
        for (const id of [preparing.id, running.id]) {
          const got = yield* repo.get(id);
          assert(Option.isSome(got));
          assert.strictEqual(got.value.status, 'interrupted');
          assert.deepStrictEqual(got.value.error, {
            tag: 'Interrupted',
            message: 'interrupted (llama-webui stopped)',
          });
        }
        const finished = yield* repo.get(done.id);
        assert(Option.isSome(finished));
        assert.deepStrictEqual([finished.value.status, finished.value.error], ['done', null]);
      }),
    ),
  );

  it.effect("a run keeps its profile while it exists, and none once it is deleted (the server's snapshot stays)", () =>
    fresh(
      Effect.gen(function* () {
        const repo = yield* QualityRunsRepo;
        const profiles = yield* ProfilesRepo;
        const profile = yield* profiles
          .create({ name: 'A', model: 'm.gguf', host: '127.0.0.1', port: 9999, args: [], env: {} })
          .pipe(Effect.orDie);
        const server = { ...newRun().server, profileId: profile.id, profileName: 'A' };
        const run = yield* repo.create(newRun({ profileId: profile.id, server }));
        assert.strictEqual(run.server.profileId, profile.id);
        const gone = yield* repo.create(newRun({ profileId: 12345 }));
        assert.strictEqual(gone.server.profileId, null);
        yield* profiles.remove(profile.id).pipe(Effect.orDie);
        const got = yield* repo.get(run.id);
        assert(Option.isSome(got));
        assert.deepStrictEqual(got.value.server, { ...server, profileId: null });
      }),
    ),
  );
});
