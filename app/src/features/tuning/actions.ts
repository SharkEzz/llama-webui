import {
  type BenchParams,
  CACHE_TYPES,
  type CacheType,
  type Estimate,
  type FlagCatalog,
  flagOf,
  MOE_CACHE_ARGS,
  mergeFlags,
  moeCacheParams,
  type Profile,
  presetOf,
  profileModelPath,
} from '@llama-webui/shared';
import { toast } from 'sonner';
import { errorMessage, errorTag } from '@/lib/api';
import { EMPTY_FORM, formFromSpec, useBench } from '@/lib/bench';
import { useModels } from '@/lib/models';
import { createProfile, useProfiles } from '@/lib/profiles';
import { stem } from '@/lib/stem';
import { useTuning } from '@/lib/tuning';

/**
 * Every name of a flag, from the catalog of `llama-server --help` (`-fa` and `--flash-attn`); without a catalog,
 * `mergeFlags` knows only `-c` and `--ctx-size` as the same flag.
 */
export function flagNames(catalog: FlagCatalog | null): ((flag: string) => ReadonlyArray<string>) | undefined {
  return catalog ? (flag) => flagOf(catalog, flag)?.names ?? [flag] : undefined;
}

/**
 * The other server flags of the page, without those that place the experts when the estimate chose how: a profile made
 * with the MoE cache would otherwise keep it beside `-ncmoe`.
 */
export const otherFlags = (e: Pick<Estimate, 'moeCache'>, serverArgs: ReadonlyArray<string>): ReadonlyArray<string> =>
  e.moeCache === null ? serverArgs : serverArgs.filter((arg) => arg !== '--cpu-moe' && !MOE_CACHE_ARGS.includes(arg));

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
        args: mergeFlags(e.serverArgs, otherFlags(e, serverArgs), namesOf).args,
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
  const rest = mergeFlags(args, otherFlags(e, serverArgs), namesOf).args;
  useBench.setState({
    form: formFromSpec(
      { kind, modelPath, mmprojPath, draftPath, specType, profileId, params, serverArgs: rest, benchArgs, env },
      EMPTY_FORM,
    ),
    errors: {},
  });
}

function isCacheType(str: string | undefined): str is CacheType {
  return CACHE_TYPES.some((c) => c === str);
}

export type PinKey = 'ngl' | 'ncmoe' | 'dev' | 'ts' | 'kv' | 't' | 'ub';

/** Value typed to pin a flag → BenchParams patch, or an error message. */
export function parsePin(key: PinKey, text: string): Partial<BenchParams> | string {
  const t = text.trim();
  const int = (v: string) => (/^\d+$/.test(v) ? Number(v) : null);
  switch (key) {
    case 'ngl': {
      if (t === 'all') return { ngl: 'all' };
      const n = int(t);
      return n === null ? 'a number of layers or “all”' : { ngl: n };
    }
    case 'ncmoe':
    case 't':
    case 'ub': {
      const n = int(t);
      return n === null || (key !== 'ncmoe' && n === 0) ? 'an integer' : { [key]: n };
    }
    case 'dev': {
      const ids = t.split(/[\s,/]+/).filter(Boolean);
      return ids.length === 0 ? 'at least one device (CUDA0,Vulkan3)' : { dev: ids };
    }
    case 'ts': {
      const xs = t
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return xs.length < 2 || xs.some((x) => !Number.isFinite(x) || x < 0) ? 'proportions (3,1)' : { ts: xs };
    }
    case 'kv':
      return isCacheType(t) ? { ctk: t, ctv: t } : `one of ${CACHE_TYPES.join(', ')}`;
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

export const PIN_LABEL: Record<keyof BenchParams, string> = {
  ngl: '-ngl',
  ncmoe: '-ncmoe',
  dev: '-dev',
  ts: '-ts',
  ot: '-ot',
  sm: '-sm',
  fa: '-fa',
  ctk: '-ctk',
  ctv: '-ctv',
  t: '-t',
  b: '-b',
  ub: '-ub',
};

export const pinValue = (v: unknown) => (Array.isArray(v) ? v.join(',') : String(v));
