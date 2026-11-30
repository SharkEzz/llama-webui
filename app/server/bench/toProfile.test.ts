import { assert, describe, it } from '@effect/vitest';
import type { BenchRun, Profile } from '@llama-webui/shared';
import { Option } from 'effect';
import { benchSpec } from '../testing/bench.ts';
import { profileInputOf } from './toProfile.ts';

/** A finished llama-bench run of `/m/a.gguf` whose spec sets these variables. */
const runWith = (env: Record<string, string>): BenchRun => ({
  id: 3,
  kind: 'bench',
  status: 'ok',
  spec: benchSpec({ env }),
  command: 'llama-bench -m /m/a.gguf',
  hardware: { cpu: '', gpus: [], build: null },
  pp: null,
  tg: null,
  draftAcceptPct: null,
  vramPeak: [],
  error: null,
  durationMs: null,
  diskReadPeakBps: null,
  sweepId: null,
  sweepLabel: null,
  fit: null,
  createdAt: 0,
});

/** A source profile with these variables. */
const sourceWith = (env: Record<string, string>): Profile => ({
  id: 1,
  name: 'source',
  model: 'a.gguf',
  args: [],
  env,
  source: 'ui',
  createdAt: 0,
  updatedAt: 0,
});

const envOf = (run: BenchRun, source: Option.Option<Profile>) =>
  profileInputOf({ run, name: 'p', sweep: Option.none(), source, modelsDir: '/m', home: '/home/u' }).env;

describe('profileInputOf', () => {
  it("gives the created profile the run's variables over its source profile's (#175)", () => {
    assert.deepStrictEqual(envOf(runWith({ B: 'run' }), Option.some(sourceWith({ A: 'p', B: 'p' }))), {
      A: 'p',
      B: 'run',
    });
  });

  it("gives the created profile the run's variables when it has no source profile (#175)", () => {
    assert.deepStrictEqual(envOf(runWith({ B: 'run' }), Option.none()), { B: 'run' });
  });
});
