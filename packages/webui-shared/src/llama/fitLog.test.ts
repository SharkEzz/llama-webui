import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { launchLayout, pickedMoeCache } from './fitLog.ts';

/** Qwen4-35B-A3B without `-c`: `--fit` cuts the context and moves part of two layers to the next card. */
const FIT = (await readFile(join(import.meta.dirname, '../../../../testdata/llama-server-load-fit.txt'), 'utf8')).split(
  '\n',
);

const EXPERTS = 'ffn_(up|down|gate_up|gate)_(ch|)exps';

test('launchLayout: the cards in the order of the split, and what --fit moved to the next one', () => {
  expect(launchLayout(FIT)).toStrictEqual({
    devices: ['CUDA0', 'CUDA1', 'CUDA2'],
    rules: [
      { pattern: 'blk\\.17\\.ffn_down.*', device: 'CUDA1' },
      { pattern: 'blk\\.25\\.ffn_(gate|up|gate_up|down).*', device: 'CUDA2' },
    ],
    ctx: null,
  });
});

test('launchLayout: the experts of the last layers go to RAM on the last card, after the layers left there', () => {
  const layout = launchLayout([
    'I common_params_fit_impl: set ngl_per_device[0].(n_layer, n_part, overflow_type)=(5, 3, UP), id_dense_start=1',
    'I common_params_fit_impl:   - CUDA0 (NVIDIA GeForce RTX 5070 Ti):  5 layers ( 3 overflowing),  9000 MiB used,   1100 MiB free',
    'I common_fit_params: fitting params to free memory took 0.50 seconds',
    'I llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15432 MiB free',
    'I load_tensors: offloaded 5/9 layers to GPU',
  ]);
  expect(layout.rules).toStrictEqual([
    { pattern: 'blk\\.6\\.ffn_(gate|gate_up|down).*', device: 'CPU' },
    { pattern: `blk\\.7\\.${EXPERTS}`, device: 'CPU' },
    { pattern: `blk\\.8\\.${EXPERTS}`, device: 'CPU' },
  ]);
});

test('launchLayout: every expert is in RAM when --fit ends on its dense-only pass', () => {
  const full = FIT.findIndex((line) => line.includes('converting dense-only layers'));
  const end = FIT.findIndex((line) => line.includes('successfully fit params'));
  const { rules } = launchLayout([...FIT.slice(0, full), ...FIT.slice(end)]);
  // As `set_ngl_tensor_split_tbo`: the last card has 41 layers, the first of them whole.
  expect(rules).toHaveLength(40);
  expect(rules[0]).toStrictEqual({ pattern: `blk\\.1\\.${EXPERTS}`, device: 'CPU' });
  expect(rules.at(-1)).toStrictEqual({ pattern: `blk\\.40\\.${EXPERTS}`, device: 'CPU' });

  const two = launchLayout([
    'I common_params_fit_impl: filling dense-only layers back-to-front:',
    'I common_params_fit_impl:   - CUDA1 (NVIDIA GeForce RTX 3070)   :  2 layers,   6000 MiB used,   1100 MiB free',
    'I common_params_fit_impl:   - CUDA0 (NVIDIA GeForce RTX 5070 Ti):  2 layers,  14000 MiB used,   1100 MiB free',
    'I common_fit_params: fitting params to free memory took 0.50 seconds',
    'I using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15432 MiB free',
    'I using device CUDA1 (NVIDIA GeForce RTX 3070) (0000:0b:00.0) - 7551 MiB free',
    'I load_tensors: offloaded 4/9 layers to GPU',
  ]);
  expect(two.rules.map((rule) => rule.pattern)).toStrictEqual([5, 6, 8].map((i) => `blk\\.${i}\\.${EXPERTS}`));
});

test('launchLayout: --moe-cache-fit keeps every expert in RAM, unless the placement was given', () => {
  // The line as `common_moe_cache_fit` writes it; --fit then gives up, the tensors being placed already.
  const launch = (placement: string) =>
    launchLayout([
      `I cmn  common_moe_c: same as: ${placement}--moe-cache-mib 9216 --moe-cache-host-mib 0 --moe-cache-cpu-share 0.00 -lm mmap -t 6 -tb 6 -ub 2048`,
      'W common_fit_params: failed to fit params to free device memory: model_params::tensor_buft_overrides already set by user, abort',
      'I common_fit_params: fitting params to free memory took 0.50 seconds',
      'I llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15432 MiB free',
      'I load_tensors: offloaded 42/42 layers to GPU',
    ]);
  expect(launch('-cmoe ')).toStrictEqual({
    devices: ['CUDA0'],
    rules: [{ pattern: EXPERTS, device: 'CPU' }],
    ctx: null,
  });
  expect(launch('').rules).toStrictEqual([]);
});

test('launchLayout: no rule when --fit changed nothing or gave up', () => {
  const using = 'using device CUDA0 (NVIDIA GeForce RTX 5070 Ti) (0000:01:00.0) - 15432 MiB free';
  const offloaded = 'load_tensors: offloaded 42/42 layers to GPU';
  expect(launchLayout([using, offloaded])).toStrictEqual({ devices: ['CUDA0'], rules: [], ctx: null });
  const failed = 'W common_fit_params: failed to fit params to free device memory: n_gpu_layers already set by user';
  const start = FIT.findIndex((line) => line.includes('successfully fit params'));
  expect(launchLayout([...FIT.slice(0, start), failed, ...FIT.slice(start + 1)]).rules).toStrictEqual([]);
  expect(launchLayout([])).toStrictEqual({ devices: [], rules: [], ctx: null });
});

test('launchLayout: the context the main model opened, not a trial of --fit nor that of the MTP', () => {
  const context = (size: number) => `0.07.157.813 I llama_context: n_ctx                 = ${size}`;
  const start = FIT.findIndex((line) => line.includes('fitting params to device memory'));
  expect(start).toBeGreaterThan(-1);
  const log = [...FIT.slice(0, start + 1), context(262_144), ...FIT.slice(start + 1), context(16_384), context(4096)];
  expect(launchLayout(log).ctx).toBe(16_384);
  expect(launchLayout(log).rules).toHaveLength(2);
});

test('pickedMoeCache: the arguments of the one line that ends the report of --moe-cache-fit (#213)', async () => {
  // Qwen4-35B-A3B with `-cmoe --moe-cache-fit` on one card
  const log = await readFile(join(import.meta.dirname, '../../../../testdata/llama-server-load-moe-cache.txt'), 'utf8');
  const picked = log.split('\n').flatMap((line) => {
    const args = pickedMoeCache(line);
    return args === null ? [] : [args];
  });
  expect(picked).toEqual([
    '--moe-cache-mib 8751 --moe-cache-host-mib 0 --moe-cache-cpu-share 0.00 -lm none -t 6 -tb 6 -ub 8192 -b 8192'.split(
      ' ',
    ),
  ]);
});

test('pickedMoeCache: -cmoe comes with the rest when the fit placed the experts itself', () => {
  const line =
    '0.01.008.600 I common_moe_cache_fit: same as: -cmoe --moe-cache-mib 19212 --moe-cache-host-mib 0 --moe-cache-cpu-share 0.00 -lm dio -t 6 -tb 6 -ub 8192 -b 8192';
  expect(pickedMoeCache(line)?.slice(0, 3)).toEqual(['-cmoe', '--moe-cache-mib', '19212']);
  expect(pickedMoeCache('I common_moe_cache_fit: the MoE cache is not used')).toBeNull();
});
