import { Exit, Option, Schema } from 'effect';
import { HttpApi } from 'effect/http-api';
import { expect, test } from 'vitest';
import { issuesOf } from './api/errors.ts';
import { SetupApi } from './api/SetupApi.ts';
import { SweepRequest } from './api/SweepsApi.ts';
import { PlanRequest, TuningApi } from './api/TuningApi.ts';
import type { BenchDevice } from './bench.ts';
import { STRICT } from './profile.ts';
import { around, deviceSets, DiskSpeedRequest, EstimateRequest, gpuDevices } from './tuning.ts';

const refusedBy = (schema: Schema.Decoder<unknown>) => (input: unknown) =>
  Option.map(Exit.findErrorOption(Schema.decodeUnknownExit(schema, STRICT)(input)), (error) => issuesOf(error.issue));

test('EstimateRequest takes a model, a preset, pinned flags and a context between 512 and 10000000', () => {
  const decode = Schema.decodeUnknownExit(EstimateRequest, STRICT);
  const body = { modelPath: '/m/a.gguf', mmprojPath: null, preset: 'chat', pinned: { ngl: 'all' }, ctx: 4096 };
  expect(decode(body)).toEqual(Exit.succeed(body));
  const refused = refusedBy(EstimateRequest);
  expect(refused({ modelPath: '', preset: 'chat' })).toEqual(
    Option.some([{ path: ['modelPath'], message: 'cannot be empty' }]),
  );
  expect(refused({ modelPath: '/m/a.gguf', preset: 'chat', ctx: 511 })).toEqual(
    Option.some([{ path: ['ctx'], message: 'at least 512' }]),
  );
  expect(refused({ modelPath: '/m/a.gguf', preset: 'chat', ctx: 10_000_001 })).toEqual(
    Option.some([{ path: ['ctx'], message: 'at most 10000000' }]),
  );
  expect(refused({ modelPath: '/m/a.gguf', preset: 'chat', other: 1 })).toEqual(
    Option.some([{ path: ['other'], message: 'unknown key' }]),
  );
  // Any slug is a preset to look up (an unknown one is the server's 404); what is no slug is refused here
  expect(refused({ modelPath: '/m/a.gguf', preset: 'fast' })).toEqual(Option.none());
  expect(refused({ modelPath: '/m/a.gguf', preset: 'No Pe' })).toEqual(
    Option.some([{ path: ['preset'], message: 'unknown preset' }]),
  );
});

test('DiskSpeedRequest takes a non-empty model path and nothing else', () => {
  expect(Schema.decodeExit(DiskSpeedRequest, STRICT)({ modelPath: '/m/a.gguf' })).toEqual(
    Exit.succeed({ modelPath: '/m/a.gguf' }),
  );
  const refused = refusedBy(DiskSpeedRequest);
  expect(refused({ modelPath: '' })).toEqual(Option.some([{ path: ['modelPath'], message: 'cannot be empty' }]));
  expect(refused({ modelPath: '/m/a.gguf', x: 1 })).toEqual(Option.some([{ path: ['x'], message: 'unknown key' }]));
});

test('the plan and the creation of a sweep report the issues of the spec under spec', () => {
  expect(refusedBy(PlanRequest)({})).toEqual(Option.some([{ path: ['spec'], message: 'Missing key' }]));
  const issues = refusedBy(SweepRequest)({ spec: { modelPath: '/m/a.gguf', preset: 'chat' } });
  expect(Option.map(issues, (list) => list.map((i) => i.path))).toEqual(Option.some([['spec', 'name']]));
  expect(refusedBy(SweepRequest)({ spec: {}, stopServer: 'x' }).pipe(Option.map((l) => l.at(-1)))).toEqual(
    Option.some({ path: ['stopServer'], message: 'Expected boolean' }),
  );
});

test('the tuning and setup endpoints', () => {
  const listed: Array<string> = [];
  HttpApi.reflect(HttpApi.make('e8').add(TuningApi).add(SetupApi), {
    onGroup: () => undefined,
    onEndpoint: ({ endpoint }) => {
      listed.push(`${endpoint.method} ${endpoint.path}`);
    },
  });
  expect(listed).toEqual([
    'GET /api/tuning/checks',
    'GET /api/tuning/hardware',
    'POST /api/tuning/disk-speed',
    'POST /api/tuning/estimate',
    'POST /api/tuning/plan',
    'GET /api/setup',
  ]);
});

/** The devices of the development machine (`hw3()` of the server's tests): two CUDA cards, their Vulkan copies, the iGPU, an AMD card and the host. */
const devices = (): ReadonlyArray<BenchDevice> => {
  const dev = (id: string, name: string, totalMib: number): BenchDevice => ({
    id,
    name,
    totalMib,
    freeMib: totalMib,
    backend: id.replace(/\d+$/, ''),
  });
  return [
    dev('CUDA0', 'NVIDIA GeForce RTX 5070 Ti', 15933),
    dev('CUDA1', 'NVIDIA GeForce RTX 5060 Ti', 15941),
    dev('Vulkan0', 'AMD Ryzen 5 9600X 6-Core Processor (RADV RAPHAEL_MENDOCINO)', 32103),
    dev('Vulkan1', 'NVIDIA GeForce RTX 5070 Ti', 16303),
    dev('Vulkan2', 'NVIDIA GeForce RTX 5060 Ti', 16311),
    dev('Vulkan3', 'AMD Radeon RX 9070 XT (RADV GFX1201)', 16304),
    dev('BLAS', 'OpenBLAS', 0),
  ];
};

test('around keeps the neighbours that are not negative', () => {
  expect(around({ n: 4, step: 4, span: 8 })).toEqual([0, 4, 8, 12]);
  expect(around({ n: 16, step: 4, span: 8 })).toEqual([8, 12, 16, 20, 24]);
  expect(around({ n: 3, step: 2, span: 3 })).toEqual([0, 2, 4, 6]);
  expect(around({ n: 4, step: 0, span: 8 })).toEqual([]);
});

test('deviceSets lists the current set first and nothing when only one set exists', () => {
  expect(deviceSets({ current: ['CUDA0'], gpus: gpuDevices(devices()) })).toEqual([
    ['CUDA0'],
    ['CUDA0', 'CUDA1', 'Vulkan3'],
    ['CUDA0', 'CUDA1'],
    ['Vulkan3'],
  ]);
  expect(deviceSets({ current: ['none'], gpus: [] })).toEqual([]);
  expect(deviceSets({ current: [], gpus: gpuDevices(devices()).slice(0, 1) })).toEqual([]);
});
