import { Array as Arr, Option, Record, String as Str } from 'effect';
import { withoutSetpriv } from '../process/setpriv.ts';

const MODEL_FLAGS = ['-m', '--model'];

/** The variables llama-server reads as a flag with a value, among those that tell where a model goes and its caches' size. */
const VALUES: ReadonlyArray<readonly [variable: string, flag: string]> = [
  ['LLAMA_ARG_N_GPU_LAYERS', '-ngl'],
  ['LLAMA_ARG_OVERRIDE_TENSOR', '-ot'],
  ['LLAMA_ARG_N_CPU_MOE', '-ncmoe'],
  ['LLAMA_ARG_N_CPU_FFN', '-ncffn'],
  ['LLAMA_ARG_DEVICE', '-dev'],
  ['LLAMA_ARG_SPLIT_MODE', '-sm'],
  ['LLAMA_ARG_TENSOR_SPLIT', '-ts'],
  ['LLAMA_ARG_LAZY_MODE', '-lzm'],
  ['LLAMA_ARG_CTX_SIZE', '-c'],
  ['LLAMA_ARG_N_PARALLEL', '-np'],
  ['LLAMA_ARG_UBATCH', '-ub'],
  ['LLAMA_ARG_CACHE_TYPE_K', '-ctk'],
  ['LLAMA_ARG_CACHE_TYPE_V', '-ctv'],
];
const CPU_MOE = 'LLAMA_ARG_CPU_MOE';
const SWA_FULL = 'LLAMA_ARG_SWA_FULL';
const KV_OFFLOAD = 'LLAMA_ARG_KV_OFFLOAD';
/** The negated form llama.cpp still reads: set, whatever its value, it wins over the other. */
const NO_KV_OFFLOAD = 'LLAMA_ARG_NO_KV_OFFLOAD';

/** Every variable `argsOfEnvironment` reads. */
export const PLACEMENT_VARIABLES: ReadonlyArray<string> = [
  ...Arr.map(VALUES, ([variable]) => variable),
  CPU_MOE,
  SWA_FULL,
  KV_OFFLOAD,
  NO_KV_OFFLOAD,
];

/** What llama.cpp takes for true (`is_truthy`). */
const isOn = (value: string): boolean => Arr.contains(['on', 'enabled', 'true', '1'], value);

/**
 * The flags the variables of `env` stand for (`PLACEMENT_VARIABLES`). llama-server reads its variables, then its command
 * line: put before its arguments, they give way to them, but for the rules that place a tensor (`-ot`, `-ncmoe`…), which
 * add up.
 */
export const argsOfEnvironment = (env: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const kvOffload = Record.has(env, NO_KV_OFFLOAD) ? Option.some(false) : Option.map(Record.get(env, KV_OFFLOAD), isOn);
  return [
    ...Arr.flatMap(VALUES, ([variable, flag]) =>
      Option.match(Record.get(env, variable), { onNone: () => [], onSome: (value) => [flag, value] }),
    ),
    ...(Option.exists(Record.get(env, CPU_MOE), isOn) ? ['-cmoe'] : []),
    ...(Option.exists(Record.get(env, SWA_FULL), isOn) ? ['--swa-full'] : []),
    ...Option.match(kvOffload, { onNone: () => [], onSome: (on) => [on ? '-kvo' : '-nkvo'] }),
  ];
};

/** llama.cpp takes `--n_cpu_moe` for `--n-cpu-moe`; a value after `=` is left as it is. */
const dashed = (arg: string): string => {
  if (!Str.startsWith('--')(arg)) return arg;
  const end = Option.getOrElse(Str.indexOf('=')(arg), () => arg.length);
  return `${Str.replaceAll('_', '-')(Str.slice(0, end)(arg))}${Str.slice(end)(arg)}`;
};

/** The binary and the arguments (their names with dashes) of a llama-server, from the command that runs it (behind `setpriv` or not). */
export const serverCommand = (
  argv: ReadonlyArray<string>,
): { readonly binary: string; readonly args: ReadonlyArray<string> } => {
  const own = withoutSetpriv(argv);
  return { binary: own[0] ?? '', args: Arr.map(Arr.drop(own, 1), dashed) };
};

/**
 * What a launched server was asked, its arguments after those its variables stand for: `inherited`, the ones of
 * llama-webui (`PLACEMENT_VARIABLES`), under those of its own command.
 */
export const launchedArgs = (launched: {
  readonly argv: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly inherited: Readonly<Record<string, string>>;
}): ReadonlyArray<string> => [
  ...argsOfEnvironment({ ...launched.inherited, ...launched.env }),
  ...serverCommand(launched.argv).args,
];

/** The model file `args` name (`-m`, `--model`, `=` form), the last one as llama-server takes it. */
export const modelOfArgs = (args: ReadonlyArray<string>): Option.Option<string> =>
  Arr.last(
    Arr.flatMap(args, (arg, i) => {
      if (Arr.contains(MODEL_FLAGS, arg)) return Option.toArray(Arr.get(args, i + 1));
      return Str.startsWith('--model=')(arg) ? [Str.slice('--model='.length)(arg)] : [];
    }),
  );
