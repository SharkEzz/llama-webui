import type { Estimate } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { benchOfEstimate, parsePin } from './actions';

const estimate = (moeCache: boolean | null): Estimate => ({
  ok: true,
  reason: null,
  preset: 'chat',
  params: { ngl: 'all', ncmoe: 31, dev: ['CUDA0'], b: 2048, ub: 512 },
  layers: 48,
  ctx: 32768,
  kv: 'f16',
  moeCache,
  serverArgs: [],
  rows: [],
  fit: { verdict: 'fits', vram: [], ramBytes: 0, ramAvailableBytes: 0, reason: null },
  ramOverflowBytes: 0,
  diskReadBytesPerToken: 0,
  warnings: [],
});

test('the MoE cache is measured on llama-server, with the flags of the recommendation (#213)', () => {
  expect(benchOfEstimate(estimate(true), {})).toEqual({
    kind: 'server',
    params: { ngl: 'all', dev: ['CUDA0'] },
    args: ['-cmoe', '--moe-cache-fit', '-c', '32768', '--fit', 'off'],
  });
  for (const moeCache of [false, null])
    expect(benchOfEstimate(estimate(moeCache), {})).toEqual({
      kind: 'bench',
      params: estimate(moeCache).params,
      args: ['-c', '32768'],
    });
});

test('a pinned value follows the rules of the server', () => {
  expect(parsePin('ngl', ' 20 ')).toEqual({ ngl: 20 });
  expect(parsePin('ngl', 'auto')).toEqual({ ngl: 'auto' });
  expect(parsePin('ngl', 'some')).toBeTypeOf('string');
  expect(parsePin('t', '16')).toEqual({ t: 16 });
  expect(parsePin('ncmoe', '0')).toEqual({ ncmoe: 0 });
  for (const [key, text] of [
    ['t', '2000'],
    ['t', '0'],
    ['t', ''],
    ['ub', '0'],
    ['ncmoe', '10000'],
    ['dev', 'CUDA-0'],
    ['dev', ''],
    ['ts', '3'],
    ['ts', '3,x'],
    ['kv', 'q3'],
  ] as const)
    expect(parsePin(key, text), `${key} ${text}`).toBeTypeOf('string');
  expect(parsePin('dev', 'CUDA0, Vulkan3')).toEqual({ dev: ['CUDA0', 'Vulkan3'] });
  expect(parsePin('ts', '3/1')).toEqual({ ts: [3, 1] });
  expect(parsePin('kv', 'q8_0')).toEqual({ ctk: 'q8_0', ctv: 'q8_0' });
});
