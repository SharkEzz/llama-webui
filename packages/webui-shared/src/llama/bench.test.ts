import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ERROR_LINE, OOM_LINE, parseBenchHelp, parseBenchJson, parseBenchProgress, parseDeviceList } from './bench.ts';

const fixture = (path: string) => readFile(join(import.meta.dirname, '../../../../testdata', path), 'utf8');

const bench = (name: string) => fixture(`llama-bench/${name}`);

test('parseBenchJson reads pp and tg from a real run', async () => {
  const r = parseBenchJson(await bench('ok.json'))!;
  expect(r.pp!.tps).toBeCloseTo(9817.38, 1);
  expect(r.pp!.tokens).toBe(64);
  expect(r.tg!.tps).toBeCloseTo(410.81, 1);
  expect(r.tg!.tokens).toBe(16);
  expect(r.tg!.stddev).toBeGreaterThan(0);
  expect(r.build).toBe('b12119 (6f1e65437)');
});

test('parseBenchJson gives null on the truncated output of a failed load', async () => {
  expect(parseBenchJson(await bench('oom-stdout.json'))).toBe(null);
});

test('parseBenchProgress reads the --progress lines', () => {
  expect(parseBenchProgress('llama-bench: benchmark 2/2: generation run 1/2')).toStrictEqual({
    phase: 'generation',
    test: 2,
    tests: 2,
    run: 1,
    runs: 2,
  });
  expect(parseBenchProgress('llama-bench: benchmark 1/2: warmup prompt run')).toStrictEqual({
    phase: 'warmup',
    test: 1,
    tests: 2,
    run: null,
    runs: null,
  });
  expect(parseBenchProgress('llama-bench: benchmark 1/2: starting')).toBe(null);
  expect(parseBenchProgress('ggml_cuda_init: found 2 CUDA devices')).toBe(null);
});

test('parseDeviceList keeps names with parentheses', async () => {
  const d = parseDeviceList(await bench('list-devices.txt'));
  expect(d).toHaveLength(7);
  expect(d.find((x) => x.id === 'Vulkan3')).toStrictEqual({
    id: 'Vulkan3',
    name: 'AMD Radeon RX 9070 XT (RADV GFX1201)',
    totalMib: 16304,
    freeMib: 16225,
    backend: 'Vulkan',
  });
  expect(d.find((x) => x.id === 'BLAS')?.backend).toBe('BLAS');
});

test('parseDeviceList reads a long device id in linear time', () => {
  const id = `${'0'.repeat(50_000)}x7`;
  const start = performance.now();
  const [device] = parseDeviceList(`  ${id}: GPU (100 MiB, 50 MiB free)`);
  expect(device?.backend).toBe(`${'0'.repeat(50_000)}x`);
  expect(performance.now() - start).toBeLessThan(100);
});

test('ERROR_LINE and OOM_LINE pick the lines that say why a tool stopped', async () => {
  const lines = (await bench('oom-stderr.txt')).split('\n');
  expect(lines.some((l) => OOM_LINE.test(l))).toBe(true);
  expect(ERROR_LINE.test('llama_model_load: error loading model: tensor data is not within bounds')).toBe(true);
  expect(ERROR_LINE.test("terminate called after throwing an instance of 'std::runtime_error' what(): x")).toBe(true);
  expect(ERROR_LINE.test('load_tensors: offloaded 49/49 layers to GPU')).toBe(false);
});

test('parseBenchHelp lists every name of every flag of llama-bench --help', async () => {
  const flags = parseBenchHelp(await bench('help.txt'));
  // Short and long names, a flag without a short name, and the one whose names have no comma between them.
  for (const flag of ['-m', '--model', '-o', '--output', '--progress', '--list-devices', '-ot', '--override-tensor'])
    expect(flags.includes(flag), flag).toBe(true);
  for (const flag of [
    '-ngl',
    '-ncmoe',
    '-dev',
    '-ts',
    '-sm',
    '-fa',
    '-ctk',
    '-ctv',
    '-t',
    '-b',
    '-ub',
    '-r',
    '-p',
    '-n',
  ])
    expect(flags.includes(flag), flag).toBe(true);
  // Neither a value nor a word of the text around the flags.
  expect(flags.filter((flag) => !/^-{1,2}[A-Za-z][\w-]*$/.test(flag))).toStrictEqual([]);
  expect(flags.includes('-last')).toBe(false);
});

test('parseBenchHelp gives nothing for a text that lists no flag', () => {
  expect(parseBenchHelp('error: unknown\nusage: llama-bench [options]\n')).toStrictEqual([]);
});
