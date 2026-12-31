/**
 * The flags the installed llama-server accepts, read from its `--help`. llama.cpp prints each flag the same
 * way (common/arg.cpp, `common_arg::to_string`): its names and value at column 0, its help from column 40 or,
 * when the names and value are too long for that, on the next line; the help's other lines indented by 40.
 * The catalogue only helps typing (completion, a description, a warning): nothing is refused on its word.
 */
import type { Flag } from '../api/FlagsApi.ts';

export interface FlagCatalog {
  flags: ReadonlyArray<Flag>;
  /** Every name of every flag. */
  byName: Map<string, Flag>;
}

/**
 * Whether an argument names a flag (`-c`, `--numa`, `--ctx-size=8192`, and `---c`, which llama-server refuses), not a
 * value (`-1`, `-.5`, `-`).
 */
export const isFlag = (arg: string): boolean => /^-(?!\.?\d)./.test(arg);

const HELP_COLUMN = 40;
const INDENT = ' '.repeat(HELP_COLUMN);
const SECTION = /^----- (.+) -----$/;
const NAME = /^(-[^\s,]+)(,)?\s*/;

/** The names and the value of the part of a line left of the help column. */
function namesAndValue(prefix: string): { names: string[]; value?: string } {
  const names: string[] = [];
  let rest = prefix;
  for (let m = NAME.exec(rest); m; m = NAME.exec(rest)) {
    names.push(m[1]!);
    rest = rest.slice(m[0].length);
    if (!m[2]) break; // no comma: what follows is the value
  }
  const value = rest.trim();
  return value ? { names, value } : { names };
}

/** Catalogue rebuilt from the flag list (as the API sends it in JSON). */
export function catalogFrom(flags: ReadonlyArray<Flag>): FlagCatalog {
  const byName = new Map<string, Flag>();
  for (const f of flags) for (const n of f.names) byName.set(n, f);
  return { flags, byName };
}

export function parseHelp(text: string): FlagCatalog {
  const flags: Flag[] = [];
  let section = '';
  let help: string[] | null = null;
  let entry: Omit<Flag, 'help'> | null = null;
  const close = () => {
    if (entry && help) flags.push({ ...entry, help: help.join(' ') });
    entry = null;
    help = null;
  };
  for (const line of text.split('\n')) {
    const header = SECTION.exec(line);
    if (header) {
      close();
      section = header[1]!;
    } else if (line.startsWith('-')) {
      close();
      const inline = line.length > HELP_COLUMN && line.slice(HELP_COLUMN - 3, HELP_COLUMN) === '   ';
      const { names, value } = namesAndValue(inline ? line.slice(0, HELP_COLUMN) : line);
      if (names.length === 0) continue;
      entry = value === undefined ? { names, section } : { names, value, section };
      help = inline ? [line.slice(HELP_COLUMN).trim()] : [];
    } else if (help && line.startsWith(INDENT)) help.push(line.trim());
    else close();
  }
  close();
  return catalogFrom(flags);
}

/** The catalogue of a `--help` output; null when it lists no flag (the binary printed something else). */
export function catalogOfHelp(text: string): FlagCatalog | null {
  const catalog = parseHelp(text);
  return catalog.flags.length > 0 ? catalog : null;
}

/**
 * The name of the flag an argument passes, as llama.cpp reads it: the part before `=`, and in a long name `-` for `_`
 * (`--ctx_size=8192` passes `--ctx-size`). A value is given back as it is, up to its first `=`.
 */
export function flagNameOf(arg: string): string {
  const name = arg.split('=', 1)[0]!;
  return name.startsWith('--') ? name.replaceAll('_', '-') : name;
}

/** The flag an argument passes (`flagNameOf`), if the catalogue knows it. */
export function flagOf(catalog: FlagCatalog, arg: string): Flag | undefined {
  return arg.startsWith('-') ? catalog.byName.get(flagNameOf(arg)) : undefined;
}

/** The help of a flag that is still listed, but only to say what replaces it: llama-server refuses to start with it. */
const REMOVED = /^the argument has been removed\b/;
const isRemoved = (flag: Flag): boolean => REMOVED.test(flag.help);

/**
 * The values a flag lists: `{none,layer,row}` or `[on|off|auto]` in place of its value, or `allowed values: f32, f16` in
 * its help. Empty when it lists none (`N`, `<dev1,dev2,..>`).
 */
export function valuesOf(flag: Flag): string[] {
  const listed =
    /^(?:\{([^{}]+)\}|\[([^[\]]+)\])$/.exec(flag.value ?? '') ??
    /\ballowed values: ([\w.+-]+(?:, [\w.+-]+)*)/.exec(flag.help);
  const text = listed?.[1] ?? listed?.[2];
  return text === undefined ? [] : text.split(/[|,]/).map((value) => value.trim());
}

/** The variable that sets a flag, at the end of its help. */
const VARIABLE = /\(env: ([A-Z0-9_]+)\)/;

/**
 * What names devices to llama-server: the flags whose value is one or several of those `--list-devices` prints, as their
 * help says, under every name, and the variables that set them.
 */
export function deviceFlags(catalog: FlagCatalog): { names: string[]; variables: string[] } {
  const flags = catalog.flags.filter((flag) => flag.value !== undefined && flag.help.includes('--list-devices'));
  return {
    names: flags.flatMap((flag) => flag.names),
    variables: flags.flatMap((flag) => VARIABLE.exec(flag.help)?.[1] ?? []),
  };
}

/** `--long` names before `-short` ones, each in alphabetical order. */
const byLongThenName = (a: string, b: string) =>
  Number(!a.startsWith('--')) - Number(!b.startsWith('--')) || a.localeCompare(b);

/**
 * What Tab adds to `prefix`: the rest of the only name it starts, then a space; or the part all the names it
 * starts share. `candidates`: those names, without the flags llama.cpp removed and still lists.
 */
export function complete(catalog: FlagCatalog, prefix: string): { insert: string; candidates: string[] } {
  const candidates = [...catalog.byName]
    .filter(([name, flag]) => name.startsWith(prefix) && !isRemoved(flag))
    .map(([name]) => name)
    .toSorted(byLongThenName);
  if (candidates.length === 0) return { insert: '', candidates };
  if (candidates.length === 1) return { insert: `${candidates[0]!.slice(prefix.length)} `, candidates };
  let common = candidates[0]!;
  for (const c of candidates) while (!c.startsWith(common)) common = common.slice(0, -1);
  return { insert: common.slice(prefix.length), candidates };
}

/**
 * Suggestions for the word under the cursor: the flags it starts (at most `max`, all by default). None when the word is not a flag
 * being typed (a value, `--x=…`) or is already a complete known flag — Enter then keeps it instead of swapping it
 * for a longer name (`--verbose` → `--verbose-prompt`).
 */
export function flagSuggestions(catalog: FlagCatalog, word: string, max = Number.POSITIVE_INFINITY): string[] {
  if (!word.startsWith('-') || word.includes('=') || catalog.byName.has(word)) return [];
  return complete(catalog, word).candidates.slice(0, max);
}

/**
 * Whether llama-server takes an argument as a flag: it is listed, and not as removed. A value goes in the next argument:
 * llama-server looks for `--ctx-size=8192` as a whole, and refuses it.
 */
export function acceptsFlag(catalog: FlagCatalog, arg: string): boolean {
  if (arg.includes('=')) return false;
  const flag = flagOf(catalog, arg);
  return flag !== undefined && !isRemoved(flag);
}

/** An argument up to its first `=` or space: `--x=1` as `--x=`, `--x 1` as `--x …`. */
const withoutValue = (arg: string): string => {
  const end = arg.search(/[=\s]/);
  return end < 0 ? arg : `${arg.slice(0, end)}${arg[end] === '=' ? '=' : ' …'}`;
};

/**
 * The flags in `args` llama-server does not take (`acceptsFlag`), as written but without a value, which may be a key:
 * `--x=1` as `--x=`, and `--x 1` in one argument as `--x …`.
 * Values are not flags: `-1`, `-`, and whatever follows a flag that takes a value.
 */
export function unknownFlags(catalog: FlagCatalog, args: ReadonlyArray<string>): string[] {
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!isFlag(arg)) continue;
    if (!acceptsFlag(catalog, arg)) unknown.push(withoutValue(arg));
    if (!arg.includes('=') && flagOf(catalog, arg)?.value !== undefined) i++;
  }
  return unknown;
}

/** One line: names, value, help, without the environment variable that sets it. */
export function describeFlag(flag: Flag): string {
  // `(?<!\s)`: a run of spaces is tried once, from its first space, not from each of them (linear, not quadratic).
  const help = flag.help.replaceAll(/(?<!\s)\s*\(env: [A-Z0-9_]+\)/g, '').trim();
  return `${flag.names.join(', ')}${flag.value ? ` ${flag.value}` : ''}${help ? ` — ${help}` : ''}`;
}
