import { Array as Arr, String as Str } from 'effect';

/** A token that names a flag (`-c`, `--numa`, `--ctx-size=8192`), not a value (`-1`, `0`). */
const isFlag = (token: string): boolean => /^--?[a-z]/i.test(token);

/** The flag of an argument: the part before `=`. */
const flagName = (arg: string): string => Arr.headNonEmpty(Str.split(arg, '='));

/** `-c` and `--ctx-size` are the same flag; any other flag is known under its own name only. */
const ctxNames = (flag: string): ReadonlyArray<string> =>
  flag === '-c' || flag === '--ctx-size' ? ['-c', '--ctx-size'] : [flag];

/** `others` without the flags `winners` set (their values included), and the flags it lost. */
function without(
  winners: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  namesOf: (flag: string) => ReadonlyArray<string>,
): { readonly kept: Array<string>; readonly dropped: Array<string> } {
  const fixed = new Set(winners.filter(isFlag).flatMap((arg) => namesOf(flagName(arg))));
  const kept: Array<string> = [];
  const dropped: Array<string> = [];
  for (let i = 0; i < others.length; i++) {
    const arg = others[i]!;
    const flag = flagName(arg);
    if (!isFlag(arg) || !fixed.has(flag)) {
      kept.push(arg);
      continue;
    }
    if (!dropped.includes(flag)) dropped.push(flag);
    const next = others[i + 1];
    // The flag's value goes with it, unless it is written `--flag=value` or the next token is a flag
    if (!arg.includes('=') && next !== undefined && !isFlag(next)) i++;
  }
  return { kept, dropped };
}

/**
 * `winners` followed by `others` without the flags `winners` set (their values included). `namesOf` gives every name
 * of a flag; without it only `-c` and `--ctx-size` are known as the same flag.
 */
export function mergeFlags(
  winners: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  namesOf: (flag: string) => ReadonlyArray<string> = ctxNames,
): { readonly args: Array<string>; readonly dropped: Array<string> } {
  const { kept, dropped } = without(winners, others, namesOf);
  return { args: [...winners, ...kept], dropped };
}

/**
 * `under` without the flags `over` sets, then `over`: the order of a command line, where the last flag wins.
 * `dropped` lists the flags of `under` that `over` replaces.
 */
export function flagsUnder(
  under: ReadonlyArray<string>,
  over: ReadonlyArray<string>,
  namesOf: (flag: string) => ReadonlyArray<string> = ctxNames,
): { readonly args: Array<string>; readonly dropped: Array<string> } {
  const { kept, dropped } = without(over, under, namesOf);
  return { args: [...kept, ...over], dropped };
}
