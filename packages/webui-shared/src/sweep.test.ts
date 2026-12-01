import { Array as Arr, Exit, Schema } from 'effect';
import { assert, expect, test } from 'vitest';
import { issuesOf } from './api/errors.ts';
import type { BenchRun, Measure } from './bench.ts';
import { withCtx } from './bench.ts';
import { STRICT } from './profile.ts';
import {
  expandSpace,
  itemLabel,
  rankRuns,
  type ScoredRun,
  scoreOf,
  StoredSweepSpec,
  SweepSpec,
  sweepCtx,
} from './sweep.ts';

test('expandSpace crosses the dimensions in field order and applies -ts only where it fits', () => {
  const { items, droppedTs } = expandSpace(
    { fa: 'on' },
    { ngl: ['all', 20], dev: [['CUDA0'], ['CUDA0', 'CUDA1']], ts: [[3, 1]] },
  );
  expect(items).toEqual([
    { fa: 'on', ngl: 'all', dev: ['CUDA0'] },
    { fa: 'on', ngl: 'all', dev: ['CUDA0', 'CUDA1'], ts: [3, 1] },
    { fa: 'on', ngl: 20, dev: ['CUDA0'] },
    { fa: 'on', ngl: 20, dev: ['CUDA0', 'CUDA1'], ts: [3, 1] },
  ]);
  expect(droppedTs).toBe(2);
  expect(expandSpace({ ngl: 10 }, {}).items).toEqual([{ ngl: 10 }]);
});

test('expandSpace drops duplicates and a base -ts that no longer matches the devices', () => {
  const { items } = expandSpace(
    { ts: [1, 1], dev: ['CUDA0', 'CUDA1'] },
    { dev: [['CUDA0'], ['CUDA0', 'CUDA1'], ['CUDA0']] },
  );
  expect(items).toEqual([{ dev: ['CUDA0'] }, { dev: ['CUDA0', 'CUDA1'], ts: [1, 1] }]);
});

test('itemLabel names only the varying dimensions', () => {
  expect(
    itemLabel(
      { fa: 'on', ngl: 'all', dev: ['CUDA0', 'Vulkan3'], ncmoe: 8 },
      { ngl: ['all'], dev: [['CUDA0', 'Vulkan3']], ncmoe: [8] },
    ),
  ).toBe('-ngl all · -ncmoe 8 · -dev CUDA0,Vulkan3');
  expect(itemLabel({ ngl: 5 }, {})).toBe('base');
});

const m = (tps: number): Measure => ({ tps, stddev: 0, tokens: 1 });
// A run without a card read and without speculative decoding, as every run stored before the score read either
const run = (id: number, tg: number | null, status: BenchRun['status'] = 'ok') =>
  ({
    id,
    status,
    kind: 'bench',
    pp: tg === null ? null : m(1000),
    tg: tg === null ? null : m(tg),
    vramPeak: [],
    draftAcceptPct: null,
  }) as unknown as BenchRun;

const RUNS = [run(1, 44), run(2, 38), run(3, 50), run(4, 49.2), run(5, 30)];

test('ranks by the score it is given', () => {
  const ranked = rankRuns([run(1, 44), run(2, null, 'failed'), run(3, 50), run(4, 49.2)], {
    score: (r) => r.tg,
    ctx: 8192,
  });
  expect(ranked.map((r) => [r.run.id, r.rank, r.tie])).toEqual([
    [3, 1, true],
    [4, 2, true],
    [1, 3, false],
    [2, null, false],
  ]);
  expect(rankRuns([run(1, 50), run(2, 40)], { score: (r) => r.tg, ctx: 8192 })[0]!.tie).toBe(false);
  // pp weighs: the faster prompt wins although its generation is slower
  const fast: BenchRun = { ...run(6, 40), pp: m(2000) };
  const agent = rankRuns([run(1, 50), fast], { score: (r) => 0.6 * r.pp + 0.4 * r.tg, ctx: 8192 });
  expect(agent.map((r) => [r.run.id, r.rank, r.score])).toEqual([
    [6, 1, 0.6 * 2000 + 0.4 * 40],
    [1, 2, 0.6 * 1000 + 0.4 * 50],
  ]);
});

test('a run gives the score the sum of its cards and its draft acceptance (#176)', () => {
  const seen: Array<ScoredRun> = [];
  const options = {
    score: (r: ScoredRun) => {
      seen.push(r);
      return r.tg;
    },
    ctx: 8192,
  };
  scoreOf(
    {
      ...run(1, 50),
      vramPeak: [
        { key: 'a', name: 'A', mib: 1000 },
        { key: 'b', name: 'B', mib: 500 },
      ],
      draftAcceptPct: 42,
    },
    options,
  );
  scoreOf({ ...run(2, 50), vramPeak: [], draftAcceptPct: null }, options);
  assert.deepStrictEqual(
    Arr.map(seen, (r) => [r.vramPeakMib, r.draftAcceptPct]),
    [
      [1500, 42],
      [null, null],
    ],
  );
});

test('the noise band degrades pp and tg and keeps the VRAM peak and the draft acceptance (#176)', () => {
  const seen: Array<ScoredRun> = [];
  const best = { ...run(1, 50), vramPeak: [{ key: 'a', name: 'A', mib: 1000 }], draftAcceptPct: 42 };
  rankRuns([best, run(2, 40)], {
    score: (r) => {
      seen.push(r);
      return r.tg;
    },
    ctx: 8192,
  });
  assert.deepStrictEqual(
    Arr.map(seen, (r) => [r.vramPeakMib, r.draftAcceptPct]),
    [
      [1000, 42],
      [null, null],
      [1000, 42],
    ],
  );
});

test('a run whose score is null is left unranked, after the ranked ones (#176)', () => {
  const ranked = rankRuns(RUNS, { score: (r) => (r.tg > 40 ? r.tg : null), ctx: 8192 });
  assert.deepStrictEqual(
    Arr.map(ranked, (r) => r.rank),
    [1, 2, 3, null, null],
  );
});

test('a score that grows when a run slows down gives no negative noise band (#176)', () => {
  const ranked = rankRuns(RUNS, { score: (r) => -r.tg, ctx: 8192 });
  assert.isFalse(Arr.some(ranked, (r) => r.tie));
});

test('SweepSpecSchema refuses an empty value list for a dimension', () => {
  const exit = Schema.decodeExit(
    SweepSpec,
    STRICT,
  )({ name: 's', modelPath: '/m.gguf', preset: 'chat', space: { ncmoe: [] } });
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.findErrorOption(exit);
  expect(error._tag === 'Some' && issuesOf(error.value.issue)).toEqual([
    { path: ['space', 'ncmoe'], message: 'at least one value' },
  ]);
});

test('sweepCtx reads -c= and the last -c, like ctxFromArgs (#24)', () => {
  expect(sweepCtx({ serverArgs: ['-c=16384'], preset: { ctxMin: 8192 } })).toBe(16384);
  expect(sweepCtx({ serverArgs: ['-c', '4096', '--ctx-size', '8192'], preset: { ctxMin: 8192 } })).toBe(8192);
  expect(sweepCtx({ serverArgs: [], preset: { ctxMin: 16384 } })).toBe(16384);
});

test('withCtx adds -c only when the flags set no context (#24)', () => {
  expect(withCtx(['--jinja'], 32768)).toEqual(['--jinja', '-c', '32768']);
  expect(withCtx(['-c', '4096'], 32768)).toEqual(['-c', '4096']);
  expect(withCtx(['--jinja'], undefined)).toEqual(['--jinja']);
});

test('a sweep spec defaults its variables and its llama-bench flags (#175)', () => {
  const exit = Schema.decodeExit(SweepSpec, STRICT)({ name: 's', modelPath: '/m/a.gguf', preset: 'chat' });
  expect(Exit.isSuccess(exit) && exit.value.env).toEqual({});
  expect(Exit.isSuccess(exit) && exit.value.benchArgs).toEqual([]);
});

test('a sweep spec stored before env and benchArgs still decodes (#175)', () => {
  const stored = {
    name: 's',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    preset: { id: 'chat', name: 'Responsive chat', ctxMin: 8192, score: 'tg' },
    base: {},
    space: {},
    serverArgs: [],
    includeUnfit: false,
  };
  const exit = Schema.decodeExit(StoredSweepSpec)(stored);
  expect(Exit.isSuccess(exit) && exit.value.env).toEqual({});
  expect(Exit.isSuccess(exit) && exit.value.benchArgs).toEqual([]);
});
