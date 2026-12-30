import type { Estimate } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { benchOfEstimate, otherFlags } from './actions';

const estimate = (moeCache: boolean | null): Estimate => ({
  ok: true,
  reason: null,
  preset: 'chat',
  params: { ngl: 'all', ncmoe: 31, dev: ['CUDA0'], b: 2048, ub: 512 },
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

test('the flags of a profile made with the MoE cache do not stay beside -ncmoe (#213)', () => {
  const flags = ['--jinja', '-cmoe', '--moe-cache-fit', '--cache-ram', '0'];
  expect(otherFlags(estimate(false), flags)).toEqual(['--jinja', '--cache-ram', '0']);
  // The estimate chose nothing: the flags typed are kept.
  expect(otherFlags(estimate(null), flags)).toEqual(flags);
});
