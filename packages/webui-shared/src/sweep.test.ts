import { Exit, Schema } from 'effect';
import { expect, test } from 'vitest';
import { issuesOf } from './api/errors.ts';
import type { BenchRun, Measure } from './bench.ts';
import { withCtx, withMinCtx } from './bench.ts';
import { STRICT } from './profile.ts';
import { expandSpace, itemLabel, rankRuns, StoredSweepSpec, SweepSpec, sweepCtx, validationCtx } from './sweep.ts';
import { presetOf } from './tuning.ts';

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
const run = (id: number, tg: number | null, status: BenchRun['status'] = 'ok') =>
  ({ id, status, kind: 'bench', pp: tg === null ? null : m(1000), tg: tg === null ? null : m(tg) }) as BenchRun;

test('rankRuns marks ties inside the noise band and leaves failures unranked', () => {
  const ranked = rankRuns([run(1, 44), run(2, null, 'failed'), run(3, 50), run(4, 49.2)], {
    preset: 'chat',
    ctx: 8192,
  });
  expect(ranked.map((r) => [r.run.id, r.rank, r.tie])).toEqual([
    [3, 1, true],
    [4, 2, true],
    [1, 3, false],
    [2, null, false],
  ]);
  expect(rankRuns([run(1, 50), run(2, 40)], { preset: 'chat', ctx: 8192 })[0]!.tie).toBe(false);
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
  expect(sweepCtx({ serverArgs: ['-c=16384'], preset: 'chat' })).toBe(16384);
  expect(sweepCtx({ serverArgs: ['-c', '4096', '--ctx-size', '8192'], preset: 'chat' })).toBe(8192);
  expect(sweepCtx({ serverArgs: [], preset: 'chat' })).toBe(presetOf('chat').ctxMin);
});

test('a validation run has the context of its prompt, over a smaller -c', () => {
  const sizes = { p: 512, n: 128 };
  expect(validationCtx({ serverArgs: ['-c', '8192'], preset: 'chat', ...sizes })).toBe(8192);
  expect(validationCtx({ serverArgs: ['-c', '4096'], preset: 'chat', p: 4096, n: 128 })).toBe(4096 + 128 + 512);
  expect(withMinCtx(['-c', '8192', '--jinja'], 4736)).toEqual(['-c', '8192', '--jinja']);
  expect(withMinCtx(['-c', '4096', '--jinja', '--ctx-size=2048'], 4736)).toEqual(['--jinja', '-c', '4736']);
  expect(withMinCtx([], 4736)).toEqual(['-c', '4736']);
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
    preset: 'chat',
    base: {},
    space: {},
    serverArgs: [],
    includeUnfit: false,
  };
  const exit = Schema.decodeUnknownExit(StoredSweepSpec)(stored);
  expect(Exit.isSuccess(exit) && exit.value.env).toEqual({});
  expect(Exit.isSuccess(exit) && exit.value.benchArgs).toEqual([]);
});
