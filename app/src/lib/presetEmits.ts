import { flagsUnder, type PresetEmits } from '@llama-webui/shared';

/** What the user chose for one name: absent, the default (added, or replaced by the page's). */
export type EmitChoice = 'leave-out' | 'force';
export interface EmitChoices {
  readonly flags: Readonly<Record<string, EmitChoice>>;
  readonly env: Readonly<Record<string, EmitChoice>>;
}
export const NO_CHOICES: EmitChoices = { flags: {}, env: {} };

/** One change a preset makes, as the dialog lists it. */
export interface EmitLine {
  readonly kind: 'flag' | 'env';
  readonly name: string;
  /** The preset's value: null for a switch. */
  readonly value: string | null;
  /** What the page sets under that name (`-np 2`, a variable's value), null when it sets nothing. */
  readonly yours: string | null;
  readonly status: 'added' | 'replaced' | 'left-out' | 'forced';
}

/** A line's value as written: `--jinja`, `--parallel 4`, `A=1`. */
export const emitText = (l: Pick<EmitLine, 'kind' | 'name' | 'value'>): string =>
  l.kind === 'env' ? `${l.name}=${l.value ?? ''}` : l.value === null ? l.name : `${l.name} ${l.value}`;

/** A token that names a flag (`-c`, `--numa`, `--ctx-size=8192`), not a value (`-1`, `0`), as `mergeFlags` reads it. */
const isFlag = (token: string): boolean => /^--?[a-z]/i.test(token);
const flagName = (arg: string): string => arg.split('=')[0] ?? arg;

/** What `args` sets under the names `dropped` gives (the last one, which runs), with its value: `-np 2`. */
function setUnder(args: ReadonlyArray<string>, dropped: ReadonlyArray<string>): string | null {
  let found: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!isFlag(arg) || !dropped.includes(flagName(arg))) continue;
    const next = args[i + 1];
    found = !arg.includes('=') && next !== undefined && !isFlag(next) ? `${arg} ${next}` : arg;
  }
  return found;
}

const tokensOf = (f: { readonly flag: string; readonly value: string | null }) =>
  f.value === null ? [f.flag] : [f.flag, f.value];

function statusOf(choice: EmitChoice | undefined, yours: string | null): EmitLine['status'] {
  if (choice === 'leave-out') return 'left-out';
  if (yours === null) return 'added';
  return choice === 'force' ? 'forced' : 'replaced';
}

/**
 * A preset's flags and variables applied to the page's, with the user's choices: the arguments and the variables
 * that run, and one line per flag and variable of the preset, in its order (flags first).
 */
export const applyEmits = (o: {
  readonly emits: PresetEmits;
  readonly serverArgs: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly choices: EmitChoices;
  readonly namesOf?: ((flag: string) => ReadonlyArray<string>) | undefined;
}): { readonly args: Array<string>; readonly env: Record<string, string>; readonly lines: ReadonlyArray<EmitLine> } => {
  const lines: Array<EmitLine> = [];
  const under: Array<string> = [];
  const forced: Array<string> = [];
  for (const f of o.emits.flags) {
    const choice = o.choices.flags[f.flag];
    const yours = setUnder(o.serverArgs, flagsUnder(o.serverArgs, tokensOf(f), o.namesOf).dropped);
    lines.push({ kind: 'flag', name: f.flag, value: f.value, yours, status: statusOf(choice, yours) });
    if (choice === 'force') forced.push(...tokensOf(f));
    else if (choice === undefined) under.push(...tokensOf(f));
  }
  const envUnder: Record<string, string> = {};
  const envForced: Record<string, string> = {};
  for (const [name, value] of Object.entries(o.emits.env)) {
    const choice = o.choices.env[name];
    const yours = Object.hasOwn(o.env, name) ? o.env[name]! : null;
    lines.push({ kind: 'env', name, value, yours, status: statusOf(choice, yours) });
    if (choice === 'force') envForced[name] = value;
    else if (choice === undefined) envUnder[name] = value;
  }
  const withPage = flagsUnder(under, o.serverArgs, o.namesOf).args;
  return {
    args: flagsUnder(withPage, forced, o.namesOf).args,
    env: { ...envUnder, ...o.env, ...envForced },
    lines,
  };
};
