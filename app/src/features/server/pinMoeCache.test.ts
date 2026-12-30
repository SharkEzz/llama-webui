import type { Profile, ServerState, ServerView } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import { moeCachePin, pinnedInput } from './pinMoeCache';

const PICKED = ['--moe-cache-mib', '8751', '--moe-cache-host-mib', '0', '-lm', 'none', '-t', '6', '-ub', '8192'];

const profile: Profile = {
  id: 3,
  name: 'Qwen MoE',
  model: 'm.gguf',
  mmproj: 'p.gguf',
  args: ['-ngl', 'all', '-cmoe', '--moe-cache-fit', '--threads', '8', '-c', '32768'],
  env: { A: '1' },
  source: 'ui',
  createdAt: 1,
  updatedAt: 5,
};

const running = { profile: 'Qwen MoE', profileId: 3, pid: 9, host: '127.0.0.1', port: 8081 };
const ready: ServerState = { kind: 'ready', ...running, since: 1 };

const viewOf = (state: ServerState): ServerView => ({
  state,
  command: 'llama-server',
  authenticated: false,
  profileId: 3,
  moeCache: { args: PICKED, profileUpdatedAt: 5 },
});

test('the running server offers what it picked, while its profile has --moe-cache-fit', () => {
  expect(moeCachePin(viewOf(ready), [profile])).toEqual({ profile, picked: PICKED, changed: false });
  expect(moeCachePin(viewOf({ kind: 'sleeping', ...running, since: 1 }), [profile])).not.toBeNull();
  const underscores = { ...profile, args: ['--moe_cache_fit'] };
  expect(moeCachePin(viewOf(ready), [underscores])).not.toBeNull();
  // Pinned already, or no such profile
  expect(moeCachePin(viewOf(ready), [{ ...profile, args: PICKED }])).toBeNull();
  expect(moeCachePin(viewOf(ready), [])).toBeNull();
  const { moeCache: _moeCache, ...nothing } = viewOf(ready);
  expect(moeCachePin(nothing, [profile])).toBeNull();
});

test('nothing is offered before the model has loaded with the picked arguments, nor after a crash', () => {
  const states: ServerState[] = [
    { kind: 'idle' },
    { kind: 'starting', ...running, since: 1 },
    { kind: 'crashed', profile: 'Qwen MoE', profileId: 3, exitCode: 1, signal: null, at: 1 },
    { kind: 'external', pid: 9, port: 8081 },
  ];
  for (const state of states) expect(moeCachePin(viewOf(state), [profile])).toBeNull();
});

test('a profile changed since the launch is told apart: the sizes may be for another model', () => {
  expect(moeCachePin(viewOf(ready), [{ ...profile, updatedAt: 6 }])?.changed).toBe(true);
});

test('pinning replaces --moe-cache-fit and the same flags of the profile, and keeps every other field', () => {
  const pin = moeCachePin(viewOf(ready), [profile])!;
  const namesOf = (flag: string) => (flag === '-t' ? ['-t', '--threads'] : [flag]);
  expect(pinnedInput(pin, namesOf)).toEqual({
    name: 'Qwen MoE',
    model: 'm.gguf',
    mmproj: 'p.gguf',
    args: ['-ngl', 'all', '-cmoe', '-c', '32768', ...PICKED],
    env: { A: '1' },
  });
});
