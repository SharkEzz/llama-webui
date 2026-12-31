import { overrideRules } from './bench.ts';
import { flagNameOf } from './llama/flags.ts';

/** A token that names a flag (`-c`, `--numa`, `--ctx-size=8192`), not a value (`-1`, `0`). */
const isFlag = (token: string): boolean => /^--?[a-z]/i.test(token);

/** `-c` and `--ctx-size` are the same flag; any other flag is known under its own name only. */
const ctxNames = (flag: string): ReadonlyArray<string> =>
  flag === '-c' || flag === '--ctx-size' ? ['-c', '--ctx-size'] : [flag];

/**
 * `winners` followed by `others` without the flags `winners` set (their values included). `namesOf` gives every name
 * of a flag; without it only `-c` and `--ctx-size` are known as the same flag. A long name may be written with `_`.
 */
export function mergeFlags(
  winners: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  namesOf: (flag: string) => ReadonlyArray<string> = ctxNames,
): { readonly args: Array<string>; readonly dropped: Array<string> } {
  const fixed = new Set(winners.filter(isFlag).flatMap((arg) => namesOf(flagNameOf(arg))));
  const kept: Array<string> = [];
  const dropped: Array<string> = [];
  for (let i = 0; i < others.length; i++) {
    const arg = others[i]!;
    const flag = flagNameOf(arg);
    if (!isFlag(arg) || !fixed.has(flag)) {
      kept.push(arg);
      continue;
    }
    if (!dropped.includes(flag)) dropped.push(flag);
    const next = others[i + 1];
    // The flag's value goes with it, unless it is written `--flag=value` or the next token is a flag
    if (!arg.includes('=') && next !== undefined && !isFlag(next)) i++;
  }
  return { args: [...winners, ...kept], dropped };
}

/** The flags whose value is a list of tensor overrides: those of the model, then of the draft model. */
const OVERRIDE_FLAGS: ReadonlySet<string> = new Set([
  '-ot',
  '--override-tensor',
  '-otd',
  '--override-tensor-draft',
  '--spec-draft-override-tensor',
]);

/**
 * `args` with each list of tensor overrides in one argument, as llama-server reads it: the rules typed after `, ` or on
 * the next line (`-ot a=CUDA0, b=CPU`) join the first, without spaces around them nor an empty one (#271).
 */
export function joinOverrides(args: ReadonlyArray<string>): Array<string> {
  const out: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    out.push(arg);
    let value = args[i + 1];
    if (arg.includes('=') || !OVERRIDE_FLAGS.has(flagNameOf(arg)) || value === undefined || isFlag(value)) continue;
    i++;
    for (let next = args[i + 1]; next !== undefined && !next.startsWith('-'); next = args[i + 1]) {
      if (!/,\s*$/.test(value) && !/^\s*,/.test(next)) break;
      value += next;
      i++;
    }
    const rules = overrideRules(value);
    out.push(rules.length > 0 ? rules.join(',') : value);
  }
  return out;
}
