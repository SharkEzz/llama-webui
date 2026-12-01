import type { Preset } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { badgesOf, presetName } from './presets';

const PRESET: Preset = {
  slug: 'mine',
  name: 'Mine',
  description: '',
  source: 'preset "Mine"\n',
  origin: 'local',
  dynamic: false,
  reads: [],
  emits: { pins: [], flags: [], env: [], sweeps: [] },
  diagnostics: [],
  updatedAt: 1,
};

test('a preset shows what it is (#176)', () => {
  expect(badgesOf({ ...PRESET, dynamic: true, origin: 'file' })).toEqual(['dynamic', 'imported']);
  expect(
    badgesOf({ ...PRESET, diagnostics: [{ message: 'x', severity: 'error', line: 1, column: 1, length: 1 }] }),
  ).toEqual(['invalid']);
  expect(
    badgesOf({ ...PRESET, diagnostics: [{ message: 'x', severity: 'warning', line: 1, column: 1, length: 1 }] }),
  ).toEqual([]);
  expect(presetName([PRESET], 'gone')).toBe('gone');
  expect(presetName([PRESET], 'mine')).toBe('Mine');
});
