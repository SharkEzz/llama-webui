import { assert, describe, it } from '@effect/vitest';
import { LEGACY_SNAPSHOTS, scoreFn } from '@llama-webui/presets';
import { type BenchSpec, type PresetSnapshot, rankRuns, sweepCtx } from '@llama-webui/shared';
import { Array as Arr, Context, Effect, Layer, Option, Result } from 'effect';
import { SqlClient } from 'effect/sql';
import { Presets } from '../presets/Presets.ts';
import { PresetsRepo } from '../presets/PresetsRepo.ts';
import { benchSpec, CHAT, fresh, NO_HARDWARE, sweepSpec } from '../testing/bench.ts';
import { fakeModel, hw3, NO_SOFTWARE } from '../testing/tuning.ts';
import { RANKING_RUNS } from '../testing/tuningCases.ts';
import { presetSnapshot } from '../tuning/recommend.ts';
import { BenchRunsRepo, runFilters } from './BenchRunsRepo.ts';
import { SweepsRepo } from './SweepsRepo.ts';

/** `n` items of a sweep over `-ncmoe`. */
const items = (n: number) =>
  Arr.makeBy(n, (i) => ({
    spec: { ...benchSpec(), params: { ncmoe: i } } satisfies BenchSpec,
    label: `-ncmoe ${i}`,
    fit: 'fits' as const,
  }));

describe('SweepsRepo', () => {
  it.effect('a sweep counts its queued items, cascades on delete and forgets a deleted best run', () =>
    fresh(
      Effect.gen(function* () {
        const runs = yield* BenchRunsRepo;
        const sweeps = yield* SweepsRepo;
        const s = yield* sweeps.create(sweepSpec(), CHAT);
        const queued = yield* runs.enqueue(s.id, items(3));
        assert.deepStrictEqual(
          Arr.map(queued, (r) => [r.status, r.sweepId, r.sweepLabel, r.fit]),
          [
            ['queued', s.id, '-ncmoe 0', 'fits'],
            ['queued', s.id, '-ncmoe 1', 'fits'],
            ['queued', s.id, '-ncmoe 2', 'fits'],
          ],
        );
        const [first, second, third] = queued;
        assert(first !== undefined && second !== undefined && third !== undefined);
        const counted = yield* sweeps.get(s.id);
        assert(Option.isSome(counted));
        assert.strictEqual(counted.value.counts.total, 3);
        assert.strictEqual(counted.value.counts.queued, 3);
        const next = yield* runs.nextQueued(s.id);
        assert.deepStrictEqual(
          Option.map(next, (r) => r.id),
          Option.some(first.id),
        );
        yield* runs.begin(first.id, { command: 'cmd', hardware: NO_HARDWARE });
        yield* runs.finish(first.id, {
          status: 'ok',
          pp: { tps: 900, stddev: 9, tokens: 512 },
          tg: { tps: 50, stddev: 0.5, tokens: 128 },
        });
        const withBest = yield* sweeps.setStatus(s.id, 'running', { bestRunId: first.id });
        assert.deepStrictEqual(withBest.best, { label: '-ncmoe 0', kind: 'bench', ppTps: 900, tgTps: 50 });
        // Sweep runs are hidden by default.
        const oneOff = yield* runs.list(runFilters({}));
        assert.deepStrictEqual(oneOff, []);
        yield* runs.delete(first.id);
        const forgot = yield* sweeps.get(s.id);
        assert(Option.isSome(forgot));
        assert.strictEqual(forgot.value.bestRunId, null);
        assert.strictEqual(forgot.value.best, null);
        const cancelled = yield* runs.cancelQueued(s.id);
        assert.strictEqual(cancelled, 2);
        const deleted = yield* sweeps.delete(s.id);
        assert.deepStrictEqual(deleted, Option.some({ runIds: [second.id, third.id] }));
        const left = yield* runs.list(runFilters({ sweep: 'all' }));
        assert.deepStrictEqual(left, []);
      }),
    ),
  );

  it.effect('stopOrphans interrupts running sweeps and their running item', () =>
    fresh(
      Effect.gen(function* () {
        const runs = yield* BenchRunsRepo;
        const sweeps = yield* SweepsRepo;
        const s = yield* sweeps.create(sweepSpec(), CHAT);
        const [a] = yield* runs.enqueue(s.id, items(2));
        assert(a !== undefined);
        yield* runs.begin(a.id, { command: 'c', hardware: NO_HARDWARE });
        const orphanRuns = yield* runs.stopOrphans;
        assert.strictEqual(orphanRuns, 1);
        const orphanSweeps = yield* sweeps.stopOrphans;
        assert.strictEqual(orphanSweeps, 1);
        const stopped = yield* sweeps.get(s.id);
        assert.deepStrictEqual(
          Option.map(stopped, (sweep) => sweep.status),
          Option.some('interrupted'),
        );
        const run = yield* runs.get(a.id);
        assert.deepStrictEqual(
          Option.map(run, (r) => r.error),
          Option.some('interrupted (llama-webui stopped)'),
        );
        const requeued = yield* runs.requeueInterrupted(s.id);
        assert.strictEqual(requeued, 1);
        const after = yield* sweeps.get(s.id);
        assert.deepStrictEqual(
          Option.map(after, (sweep) => sweep.counts.queued),
          Option.some(2),
        );
      }),
    ),
  );

  it.effect('deleting a sweep that is gone returns none', () =>
    fresh(
      Effect.gen(function* () {
        const sweeps = yield* SweepsRepo;
        const s = yield* sweeps.create(sweepSpec(), CHAT);
        const first = yield* sweeps.delete(s.id);
        assert.deepStrictEqual(first, Option.some({ runIds: [] }));
        const second = yield* sweeps.delete(s.id);
        assert.deepStrictEqual(second, Option.none());
        const missing = yield* sweeps.get(s.id);
        assert.deepStrictEqual(missing, Option.none());
      }),
    ),
  );

  it.effect('the list is newest first, the running sweep is the latest running one, and a spec reads back', () =>
    fresh(
      Effect.gen(function* () {
        const sweeps = yield* SweepsRepo;
        const spec = sweepSpec({ name: 'first', serverArgs: ['-c', '8192'], includeUnfit: true });
        const a = yield* sweeps.create(spec, CHAT);
        assert.deepStrictEqual(a.spec, { ...spec, preset: CHAT });
        const b = yield* sweeps.create(sweepSpec({ name: 'second' }), CHAT);
        const none = yield* sweeps.running;
        assert.deepStrictEqual(
          Option.map(none, (sweep) => sweep.id),
          Option.some(b.id),
        );
        const ended = yield* sweeps.setStatus(b.id, 'done', { finishedAt: 99 });
        assert.deepStrictEqual([ended.status, ended.finishedAt], ['done', 99]);
        const running = yield* sweeps.running;
        assert.deepStrictEqual(
          Option.map(running, (sweep) => sweep.id),
          Option.some(a.id),
        );
        const list = yield* sweeps.list;
        assert.deepStrictEqual(
          Arr.map(list, (sweep) => sweep.name),
          ['second', 'first'],
        );
      }),
    ),
  );
  it.effect('a sweep stored with the old preset id reads as its frozen snapshot (#176)', () =>
    fresh(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sweeps = yield* SweepsRepo;
        const s = yield* sweeps.create(sweepSpec({ preset: 'agent' }), CHAT);
        // As the sweeps stored before the snapshots: the preset's id
        yield* sql`UPDATE sweeps SET spec_json = json_set(spec_json, '$.preset', 'agent') WHERE id = ${s.id}`;
        const read = yield* sweeps.get(s.id);
        assert.deepStrictEqual(
          Option.map(read, (sweep) => sweep.spec.preset),
          Option.some(LEGACY_SNAPSHOTS.agent),
        );
      }),
    ),
  );

  it.effect('a new sweep stores the snapshot it was created with', () =>
    fresh(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sweeps = yield* SweepsRepo;
        const snap = { id: 'mine', name: 'Mine', ctxMin: 4096, score: 'pp + tg' };
        const s = yield* sweeps.create(sweepSpec(), snap);
        const rows = yield* sql<{
          readonly id: string;
          readonly name: string;
          readonly ctxMin: number;
          readonly score: string;
        }>`
          SELECT json_extract(spec_json, '$.preset.id') AS id, json_extract(spec_json, '$.preset.name') AS name,
            json_extract(spec_json, '$.preset.ctxMin') AS ctxMin, json_extract(spec_json, '$.preset.score') AS score
          FROM sweeps WHERE id = ${s.id}`;
        assert.deepStrictEqual(rows, [snap]);
        const read = yield* sweeps.get(s.id);
        assert.deepStrictEqual(
          Option.map(read, (sweep) => sweep.spec.preset),
          Option.some(snap),
        );
      }),
    ),
  );

  it.effect("a sweep's ranking survives the deletion of its preset (#176)", () =>
    fresh(
      Effect.gen(function* () {
        const built = yield* Layer.build(Presets.layer.pipe(Layer.provide(PresetsRepo.layer)));
        const presets = Context.get(built, Presets);
        const sweeps = yield* SweepsRepo;
        const made = yield* presets.create('preset "Ranked"\nscore = tg * 2 + pp / 100');
        const use = yield* presets.use(made.slug);
        const snap = Result.getOrThrow(
          presetSnapshot({ preset: use, hw: hw3(), model: fakeModel(), software: NO_SOFTWARE }),
        );
        const s = yield* sweeps.create(sweepSpec({ preset: made.slug }), snap);
        const order = (preset: PresetSnapshot) =>
          Arr.map(
            rankRuns(RANKING_RUNS, { score: scoreFn(preset.score), ctx: sweepCtx({ ...s.spec, preset }) }),
            (r) => r.run.id,
          );
        const before = order(s.spec.preset);
        yield* presets.remove(made.slug);
        const read = yield* sweeps.get(s.id);
        assert.deepStrictEqual(
          Option.map(read, (sweep) => sweep.spec.preset),
          Option.some(snap),
        );
        assert.deepStrictEqual(
          Option.map(read, (sweep) => order(sweep.spec.preset)),
          Option.some(before),
        );
      }).pipe(Effect.scoped),
    ),
  );
});
