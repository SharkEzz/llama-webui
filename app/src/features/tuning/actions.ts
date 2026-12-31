import {
  BENCH_FIELDS,
  type BenchParams,
  CACHE_TYPES,
  type Estimate,
  MOE_CACHE_ARGS,
  mergeFlags,
  moeCacheParams,
  type Profile,
  presetOf,
  profileModelPath,
} from '@llama-webui/shared';
import { Schema } from 'effect';
import { toast } from 'sonner';
import { errorMessage, errorTag } from '@/lib/api';
import { EMPTY_FORM, formFromSpec, useBench } from '@/lib/bench';
import { useModels } from '@/lib/models';
import { createProfile, useProfiles } from '@/lib/profiles';
import { stem } from '@/lib/stem';
import { splitMoePlacement, useTuning } from '@/lib/tuning';

/**
 * What the Benchmark form gets of the estimate. llama-bench has no MoE cache: with it, the run goes to llama-server, on
 * the flags of the recommendation.
 */
export function benchOfEstimate(
  e: Estimate,
  pinned: BenchParams,
): { kind: 'bench' | 'server'; params: BenchParams; args: string[] } {
  const ctx = ['-c', String(e.ctx)];
  return e.moeCache
    ? {
        kind: 'server',
        params: moeCacheParams({ params: e.params, pinned }),
        args: [...MOE_CACHE_ARGS, ...ctx, '--fit', 'off'],
      }
    : { kind: 'bench', params: e.params, args: ctx };
}

/**
 * Profile built from the estimate: the estimate's flags, then the other server flags it does not set; the source
 * profile's variables, then those typed on the page.
 */
export async function profileFromEstimate(
  e: Estimate,
  namesOf?: (flag: string) => ReadonlyArray<string>,
): Promise<Profile | null> {
  const { modelPath, mmprojPath, draftPath, specType, profileId, serverArgs, env } = useTuning.getState();
  const list = useModels.getState().list;
  if (!modelPath) return null;
  const opts = { modelsDir: list?.setting ?? '~/models', home: list?.home ?? '' };
  const placed = profileModelPath(modelPath, opts);
  const mmproj = mmprojPath ? profileModelPath(mmprojPath, { ...opts, cwd: placed.cwd }).model : undefined;
  const draft = draftPath ? profileModelPath(draftPath, { ...opts, cwd: placed.cwd }).model : undefined;
  const origin = profileId !== null ? useProfiles.getState().profiles.find((p) => p.id === profileId) : undefined;
  const base = `${stem(modelPath)} — ${presetOf(e.preset).label}`;
  for (let n = 1; n < 50; n++) {
    try {
      const p = await createProfile({
        name: n === 1 ? base : `${base} (${n})`,
        model: placed.model,
        ...(mmproj ? { mmproj } : {}),
        ...(draft ? { draft } : {}),
        ...(specType ? { specType } : {}),
        ...(placed.cwd ? { cwd: placed.cwd } : {}),
        args: mergeFlags(e.serverArgs, splitMoePlacement(serverArgs).args, namesOf).args,
        env: { ...origin?.env, ...env },
      });
      toast.success(`Profile “${p.name}” created`);
      void useProfiles.getState().reload();
      return p;
    } catch (err) {
      if (errorTag(err) === 'ProfileNameTaken') continue;
      toast.error(errorMessage(err));
      return null;
    }
  }
  return null;
}

/**
 * Prefills the Benchmark form with the estimate (`benchOfEstimate`; “Server” keeps the -c and the other flags), the
 * llama-bench flags and the variables typed on the page.
 */
export function benchFromEstimate(e: Estimate, namesOf?: (flag: string) => ReadonlyArray<string>): void {
  const { modelPath, mmprojPath, draftPath, specType, profileId, serverArgs, benchArgs, env, pinned } =
    useTuning.getState();
  if (!modelPath) return;
  const { kind, params, args } = benchOfEstimate(e, pinned);
  const rest = mergeFlags(args, splitMoePlacement(serverArgs).args, namesOf).args;
  useBench.setState({
    form: formFromSpec(
      { kind, modelPath, mmprojPath, draftPath, specType, profileId, params, serverArgs: rest, benchArgs, env },
      EMPTY_FORM,
    ),
    errors: {},
  });
}

/** The rules of the server's own fields: what is pinned is what it accepts. */
const is = {
  ngl: Schema.is(BENCH_FIELDS.ngl),
  ncmoe: Schema.is(BENCH_FIELDS.ncmoe),
  dev: Schema.is(BENCH_FIELDS.dev),
  ts: Schema.is(BENCH_FIELDS.ts),
  t: Schema.is(BENCH_FIELDS.t),
  ub: Schema.is(BENCH_FIELDS.ub),
  kv: Schema.is(BENCH_FIELDS.ctk),
};

export type PinKey = 'ngl' | 'ncmoe' | 'dev' | 'ts' | 'kv' | 't' | 'ub';

/** Value typed to pin a flag → BenchParams patch, or an error message. */
export function parsePin(key: PinKey, text: string): Partial<BenchParams> | string {
  const t = text.trim();
  // A number written in digits: `1e3` or an empty text is none.
  const n = /^\d+$/.test(t) ? Number(t) : null;
  const list = t.split(/[\s,/]+/).filter(Boolean);
  switch (key) {
    case 'ngl': {
      const v = n ?? t;
      return is.ngl(v) ? { ngl: v } : 'a number of layers, “all” or “auto”';
    }
    case 'ncmoe':
      return is.ncmoe(n) ? { ncmoe: n } : 'an integer from 0 to 9999';
    case 't':
      return is.t(n) ? { t: n } : 'an integer from 1 to 1024';
    case 'ub':
      return is.ub(n) ? { ub: n } : 'an integer from 1';
    case 'dev':
      return list.length > 0 && is.dev(list) ? { dev: list } : 'device names (CUDA0,Vulkan3)';
    case 'ts': {
      const ts = list.map(Number);
      return ts.length > 1 && is.ts(ts) ? { ts } : 'proportions (3,1)';
    }
    case 'kv':
      return is.kv(t) ? { ctk: t, ctv: t } : `one of ${CACHE_TYPES.join(', ')}`;
  }
}

/** Pinnable flag of a recommendation row. */
export const PIN_OF_ROW: Record<string, PinKey> = {
  '-ngl': 'ngl',
  '-ncmoe': 'ncmoe',
  '-dev': 'dev',
  '-ts': 'ts',
  '-ctk / -ctv': 'kv',
  '-t': 't',
  '-b / -ub': 'ub',
};

export const pinValue = (v: unknown) => (Array.isArray(v) ? v.join(',') : String(v));
