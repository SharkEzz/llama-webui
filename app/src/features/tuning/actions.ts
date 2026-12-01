import {
  type BenchParams,
  CACHE_TYPES,
  type CacheType,
  type Estimate,
  type FlagCatalog,
  flagOf,
  mergeFlags,
  type Profile,
  profileModelPath,
} from '@llama-webui/shared';
import { toast } from 'sonner';
import { errorMessage, errorTag } from '@/lib/api';
import { EMPTY_FORM, formFromSpec, useBench } from '@/lib/bench';
import { useModels } from '@/lib/models';
import { applyEmits } from '@/lib/presetEmits';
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

/** The page's flags and variables with the preset's under them, as the user chose them. */
function appliedOf(e: Estimate, namesOf: ((flag: string) => ReadonlyArray<string>) | undefined) {
  const { serverArgs, env, emitChoices } = useTuning.getState();
  return applyEmits({ emits: e.emits, serverArgs, env, choices: emitChoices, namesOf });
}

/**
 * Profile built from the estimate, named after its model and `presetName`: the estimate's flags, then the other server
 * flags it does not set (the preset's under the page's); the source profile's variables, then the preset's and the
 * page's.
 */
export async function profileFromEstimate(
  e: Estimate,
  options: {
    readonly presetName: string;
    readonly namesOf?: ((flag: string) => ReadonlyArray<string>) | undefined;
  },
): Promise<Profile | null> {
  const { namesOf } = options;
  const { modelPath, mmprojPath, draftPath, specType, profileId } = useTuning.getState();
  const list = useModels.getState().list;
  if (!modelPath) return null;
  const opts = { modelsDir: list?.setting ?? '~/models', home: list?.home ?? '' };
  const placed = profileModelPath(modelPath, opts);
  const mmproj = mmprojPath ? profileModelPath(mmprojPath, { ...opts, cwd: placed.cwd }).model : undefined;
  const draft = draftPath ? profileModelPath(draftPath, { ...opts, cwd: placed.cwd }).model : undefined;
  const origin = profileId !== null ? useProfiles.getState().profiles.find((p) => p.id === profileId) : undefined;
  const applied = appliedOf(e, namesOf);
  const base = `${stem(modelPath)} — ${options.presetName}`;
  for (let n = 1; n < 50; n++) {
    try {
      const p = await createProfile({
        name: n === 1 ? base : `${base} (${n})`,
        model: placed.model,
        ...(mmproj ? { mmproj } : {}),
        ...(draft ? { draft } : {}),
        ...(specType ? { specType } : {}),
        ...(placed.cwd ? { cwd: placed.cwd } : {}),
        args: mergeFlags(e.serverArgs, applied.args, namesOf).args,
        env: { ...origin?.env, ...applied.env },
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
 * Prefills the Benchmark form with the estimate (llama-bench; “Server” keeps the -c and the other flags, the preset's
 * under the page's), the llama-bench flags and the variables of the preset and the page.
 */
export function benchFromEstimate(e: Estimate, namesOf?: (flag: string) => ReadonlyArray<string>): void {
  const { modelPath, mmprojPath, draftPath, specType, profileId, benchArgs } = useTuning.getState();
  if (!modelPath) return;
  const { args: serverArgs, env } = appliedOf(e, namesOf);
  const rest = mergeFlags(['-c', String(e.ctx)], serverArgs, namesOf).args;
  useBench.setState({
    form: formFromSpec(
      { modelPath, mmprojPath, draftPath, specType, profileId, params: e.params, serverArgs: rest, benchArgs, env },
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
