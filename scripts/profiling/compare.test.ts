import { expect, test } from 'vitest';
import { compare, VersionMismatch } from './compare.ts';
import { fixtureResults } from './report/fixture.ts';
import type { Results } from './results.ts';

const withGpu = (pct: number) => fixtureResults({ cpu: { dashboard: { clean: { 'chrome-gpu': pct } } } });

test('a difference over its threshold is a change, one under it is not', () => {
  const c = compare(withGpu(1.4), withGpu(14.4));
  expect(c.byId.get('dashboard.clean.cpu.chrome-gpu')).toMatchObject({ reference: 14.4, changed: true });
  expect(c.byId.get('dashboard.clean.cpu.chrome-gpu')?.delta).toBeCloseTo(-13);
  expect(c.changed[0]?.id).toBe('dashboard.clean.cpu.chrome-gpu');
  expect(compare(withGpu(14.1), withGpu(14.4)).changed).toEqual([]);
});

test('a tiny duration and a reference of zero are never a change by ratio alone', () => {
  const run = fixtureResults({ apiP50Ms: 0.3 }); // reference fixture: 0.1 ms
  const d = compare(run, fixtureResults()).byId.get('api./api/health.p50Ms');
  expect(d?.changed).toBe(false); // 200 % but 0.2 ms: under the 1 ms floor
  const zero = compare(withGpu(0.2), withGpu(0)).byId.get('dashboard.clean.cpu.chrome-gpu');
  expect(zero).toMatchObject({ relative: null, changed: false });
});

test('a scenario the reference lacks is shown without comparison, with a note', () => {
  const reference = fixtureResults({ without: ['tps'] });
  const c = compare(fixtureResults(), reference);
  expect([...c.byId.keys()].some((id) => id.startsWith('tps.'))).toBe(false);
  expect(c.notes.find((n) => n.scenario === 'tps')?.note).toContain('not in the reference');
});

test('a run of another format version is refused', () => {
  const old = { ...fixtureResults(), version: 0 };
  expect(() => compare(fixtureResults(), old as unknown as Results)).toThrow(VersionMismatch);
  expect(() => compare(fixtureResults(), old as unknown as Results)).toThrow(/version 0.*version 1/);
});

test('the GPU gauge is never reported as changed', () => {
  const c = compare(fixtureResults({ gpuBusy: 8 }), fixtureResults({ gpuBusy: 56 }));
  expect(c.changed.some((f) => f.kind === 'gpuBusy')).toBe(false);
});

test('a small process saving a point of CPU is a change in a clean window, not in a profiled one', () => {
  const sampler = (window: 'clean' | 'profiled', pct: number) =>
    fixtureResults({ cpu: { dashboard: { [window]: { 'nvml-worker': pct } } } });
  expect(compare(sampler('clean', 2), sampler('clean', 3.2)).byId.get('dashboard.clean.cpu.nvml-worker')?.changed).toBe(
    true,
  );
  expect(
    compare(sampler('profiled', 2), sampler('profiled', 3.2)).byId.get('dashboard.profiled.cpu.nvml-worker')?.changed,
  ).toBe(false);
});

test('one request more is a change; a build or a body that grows within its threshold is not (#141)', () => {
  const base = fixtureResults({ wire: {} });
  const c = compare(fixtureResults({ wire: { apiRequests: 5, jsBytes: 300_400, logsBytes: 21_000 } }), base);
  expect(c.byId.get('wire./.apiRequests')).toMatchObject({ delta: 1, changed: true });
  expect(c.byId.get('wire./.requests')).toMatchObject({ delta: 1, changed: true });
  expect(c.byId.get('wire./.jsBytes')?.changed).toBe(false); // 400 B: under 512 B
  expect(c.byId.get('wire./api/logs.bytes')?.changed).toBe(false); // 5 %: under 10 %
  expect(compare(fixtureResults({ wire: { jsBytes: 302_000 } }), base).byId.get('wire./.jsBytes')?.changed).toBe(true);
});

test('only a deterministic figure that grew counts as grown, never one that shrank or a timing (#141)', () => {
  const base = fixtureResults({ wire: {} });
  const grew = compare(fixtureResults({ wire: { apiRequests: 6 } }), base);
  expect(grew.grown.map((f) => f.id).toSorted()).toEqual(['wire./.apiRequests', 'wire./.requests']);
  expect(compare(fixtureResults({ wire: { apiRequests: 2, jsBytes: 100_000 } }), base).grown).toEqual([]);
  const slower = compare(fixtureResults({ wire: {}, cpu: { dashboard: { clean: { 'chrome-gpu': 40 } } } }), base);
  expect(slower.changed.length).toBeGreaterThan(0);
  expect(slower.grown).toEqual([]);
});
