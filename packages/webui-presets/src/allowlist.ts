// What an imported preset may set: a closed list of llama-server flags and of variables by exact name, each with the
// values it accepts. A local preset is free, like a profile; a preset read from a file or shared is held to the list.
import { CACHE_TYPES, type PresetRefusal } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, String as Str } from 'effect';
import type { Compiled } from './checker.ts';
import type { Emits } from './resolve.ts';
import { either } from './types.ts';

export type Rule =
  | { readonly type: 'switch' }
  | { readonly type: 'int'; readonly min: number; readonly max: number }
  | { readonly type: 'number'; readonly min: number; readonly max: number }
  | { readonly type: 'word'; readonly words: ReadonlyArray<string> };

const SWITCH: Rule = { type: 'switch' };
const int = (min: number, max: number): Rule => ({ type: 'int', min, max });
const word = (words: ReadonlyArray<string>): Rule => ({ type: 'word', words });

/**
 * Each flag an imported preset may set, under every name `llama-server --help` gives it. Left out on purpose: every
 * flag that takes a path, a URL, a host, a port, a key, a template, JSON or free text, the sampling parameters, and
 * what llama-webui or a pin already sets (`--fit` among them: the recommendation sets it).
 */
export const ALLOWED_FLAGS: ReadonlyArray<{ readonly names: ReadonlyArray<string>; readonly rule: Rule }> = [
  { names: ['--jinja', '--no-jinja'], rule: SWITCH },
  { names: ['--swa-full'], rule: SWITCH },
  { names: ['-kvo', '--kv-offload', '-nkvo', '--no-kv-offload'], rule: SWITCH },
  { names: ['--op-offload', '--no-op-offload'], rule: SWITCH },
  { names: ['--repack', '-nr', '--no-repack'], rule: SWITCH },
  { names: ['-kvu', '--kv-unified', '-no-kvu', '--no-kv-unified'], rule: SWITCH },
  { names: ['--context-shift', '--no-context-shift'], rule: SWITCH },
  { names: ['--warmup', '--no-warmup'], rule: SWITCH },
  { names: ['-cb', '--cont-batching', '-nocb', '--no-cont-batching'], rule: SWITCH },
  { names: ['--cache-prompt', '--no-cache-prompt'], rule: SWITCH },
  { names: ['--cache-idle-slots', '--no-cache-idle-slots'], rule: SWITCH },
  { names: ['--mmproj-offload', '--no-mmproj-offload'], rule: SWITCH },
  { names: ['--mlock', '--no-mmap', '--mmap'], rule: SWITCH },
  { names: ['-tb', '--threads-batch'], rule: int(1, 1024) },
  { names: ['--spec-draft-threads', '-td', '--threads-draft'], rule: int(1, 1024) },
  { names: ['--spec-draft-threads-batch', '-tbd', '--threads-batch-draft'], rule: int(1, 1024) },
  { names: ['--prio', '--prio-batch'], rule: int(-1, 3) },
  { names: ['--poll'], rule: int(0, 100) },
  { names: ['--poll-batch', '--cpu-strict', '--cpu-strict-batch'], rule: int(0, 1) },
  { names: ['-np', '--parallel'], rule: int(-1, 64) },
  { names: ['--cache-reuse'], rule: int(0, 65536) },
  { names: ['-cram', '--cache-ram'], rule: int(-1, 1_048_576) },
  { names: ['-ctxcp', '--ctx-checkpoints', '--swa-checkpoints'], rule: int(0, 1024) },
  { names: ['--reasoning-budget'], rule: int(-1, 1_048_576) },
  { names: ['--image-min-tokens', '--image-max-tokens'], rule: int(1, 65536) },
  { names: ['--draft', '--draft-n', '--draft-max', '--spec-draft-n-max'], rule: int(0, 1024) },
  { names: ['--draft-min', '--draft-n-min', '--spec-draft-n-min'], rule: int(0, 1024) },
  { names: ['--spec-draft-ngl', '-ngld', '--gpu-layers-draft', '--n-gpu-layers-draft'], rule: int(0, 999) },
  { names: ['--spec-draft-p-min', '--draft-p-min'], rule: { type: 'number', min: 0, max: 1 } },
  { names: ['--numa'], rule: word(['distribute', 'isolate', 'numactl']) },
  { names: ['-rea', '--reasoning'], rule: word(['on', 'off', 'auto']) },
  { names: ['--reasoning-format'], rule: word(['none', 'auto', 'deepseek', 'deepseek-legacy']) },
  { names: ['--spec-draft-type-k', '-ctkd', '--cache-type-k-draft'], rule: word(CACHE_TYPES) },
  { names: ['--spec-draft-type-v', '-ctvd', '--cache-type-v-draft'], rule: word(CACHE_TYPES) },
];

/** Each variable an imported preset may set, by its exact name. */
export const ALLOWED_ENV: Readonly<Record<string, Rule>> = {
  GGML_CUDA_P2P: int(0, 1),
  GGML_CUDA_ENABLE_UNIFIED_MEMORY: int(0, 1),
  GGML_CUDA_NO_PINNED: int(0, 1),
  GGML_CUDA_DISABLE_GRAPHS: int(0, 1),
  GGML_CUDA_DISABLE_FUSION: int(0, 1),
  GGML_VK_PREFER_HOST_MEMORY: int(0, 1),
};

const FLAG_RULES: ReadonlyMap<string, Rule> = new Map(
  Arr.flatMap(ALLOWED_FLAGS, (f) => Arr.map(f.names, (name) => [name, f.rule] as const)),
);

const refusal = (kind: PresetRefusal['kind'], name: string, message: string): PresetRefusal => ({
  kind,
  name,
  message,
});

/** What the source alone tells: the flags and the variables outside the list, in source order. */
export const refusedNames = (emits: Compiled['emits']): ReadonlyArray<PresetRefusal> => [
  ...Arr.flatMap(emits.flags, (name) =>
    FLAG_RULES.has(name) ? [] : [refusal('flag', name, `${name} is not a flag an imported preset can set`)],
  ),
  ...Arr.flatMap(emits.env, (name) => {
    if (Rec.has(ALLOWED_ENV, name)) return [];
    return [
      refusal(
        'env',
        name,
        Str.startsWith('LLAMA_ARG_')(name)
          ? `${name}: an imported preset cannot set a LLAMA_ARG_ variable (each one is a llama-server flag)`
          : `${name} is not a variable an imported preset can set`,
      ),
    ];
  }),
];

/** Why a value is outside its rule, or none. */
const valueIssue = (name: string, rule: Rule, value: string | null): Option.Option<string> => {
  if (rule.type === 'switch') return value === null ? Option.none() : Option.some(`${name} takes no value`);
  if (value === null) return Option.some(`${name} needs a value`);
  switch (rule.type) {
    case 'word':
      return Arr.contains(rule.words, value)
        ? Option.none()
        : Option.some(`${name}: expected ${either(rule.words)}, got “${value}”`);
    case 'int':
    case 'number': {
      const n = Str.trim(value) === '' ? Number.NaN : Number(value);
      const ok =
        Number.isFinite(n) && (rule.type === 'number' || Number.isInteger(n)) && n >= rule.min && n <= rule.max;
      return ok
        ? Option.none()
        : Option.some(
            `${name}: expected ${rule.type === 'int' ? 'an integer' : 'a number'} from ${rule.min} to ${rule.max}, got “${value}”`,
          );
    }
  }
};

/** The refusal of one value, if its name has a rule and the value is outside it. */
const checked = (kind: PresetRefusal['kind'], name: string, rule: Rule | undefined, value: string | null) =>
  rule === undefined
    ? []
    : Option.match(valueIssue(name, rule, value), {
        onNone: () => [],
        onSome: (message) => [refusal(kind, name, message)],
      });

/** What an evaluation tells: the values outside their rule (a name outside the list is `refusedNames`'s). */
export const refusedValues = (emits: Emits): ReadonlyArray<PresetRefusal> => [
  ...Arr.flatMap(emits.entries, ({ flag, value }) => checked('flag', flag, FLAG_RULES.get(flag), value)),
  ...Arr.flatMap(Rec.toEntries(emits.env), ([name, value]) => checked('env', name, ALLOWED_ENV[name], value)),
];
