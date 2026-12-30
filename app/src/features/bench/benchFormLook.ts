import {
  type ArgIssue,
  type BenchDevice,
  DEVICE_ROLE_BADGE,
  type DraftType,
  deviceRole,
  type FlagCatalog,
  ignoredByBench,
  type ServerState,
  specTypeFor,
} from '@llama-webui/shared';
import { Option } from 'effect';
import { parseEnv } from '@/components/args/argsText';
import { type BenchForm, type FormField, splitArgs } from '@/lib/bench';
import { flagNames } from '@/lib/flags';
import { fmt } from '@/lib/format';

/*
 * What the benchmark form decides, apart from React: the hints of each tool, the devices it lists, the error a field
 * shows, when Run is possible, the profile the stop dialog names and what picking a draft model fills in.
 */

/** The hint of a field llama-bench does not read. */
const IGNORED_BY_BENCH = 'Ignored by llama-bench, kept for “Create profile” and “Rerun”.';

/** The hints that change with the tool: under its tabs, under the fields it ignores, under each flags editor. */
export const KIND_HINTS: Record<
  BenchForm['kind'],
  { tool: string; ignored: string | undefined; serverArgs: string; benchArgs: string }
> = {
  bench: {
    tool: 'Raw llama.cpp measurement: no speculative decoding, no profile context.',
    ignored: IGNORED_BY_BENCH,
    serverArgs: 'Ignored by llama-bench (kept for a server run or a profile).',
    benchArgs: 'Passed as-is to llama-bench.',
  },
  server: {
    tool: 'A real llama-server: a warm-up, then r chat requests (≈ p text tokens + instruction, n generated tokens).',
    ignored: undefined,
    serverArgs: 'Passed as-is to llama-server.',
    benchArgs: 'Ignored by a server run (kept for a llama-bench run).',
  },
};

/** The editor already says what is wrong with these flags: they do not parse, or one is refused. */
const editorShowsProblem = (text: string, issue: ArgIssue) => {
  const args = splitArgs(text);
  return !Array.isArray(args) || args.some((arg, index) => Option.isSome(issue({ arg, index, args })));
};

/** The error under a flags editor: none when the editor already shows the problem. */
export const argsFieldError = (text: string, issue: ArgIssue, error: string | undefined): string | undefined =>
  editorShowsProblem(text, issue) ? undefined : error;

/** The error under the variables: none when their editor already shows one. */
export const envFieldError = (env: string, error: string | undefined): string | undefined =>
  error && !('error' in parseEnv(env)) ? error : undefined;

/** The server flags llama-bench does not apply; none while the text does not parse. */
export function ignoredFlags(serverArgs: string, catalog: FlagCatalog | null): Array<{ flag: string; why: string }> {
  const split = splitArgs(serverArgs);
  return Array.isArray(split) ? ignoredByBench({ args: split, namesOf: flagNames(catalog) }) : [];
}

export interface ShownDevice {
  id: string;
  label: string;
  badge: string | null;
}

/** The devices with memory, then each -dev of the form (from a profile or a rerun) the list lacks, so it can be removed. */
export function shownDevices(devices: readonly BenchDevice[] | null, dev: readonly string[]): ShownDevice[] {
  const all = devices ?? [];
  const gpus = all.filter((d) => d.totalMib > 0);
  const missing = dev.filter((id) => !gpus.some((d) => d.id === id));
  return [
    ...gpus.map((d) => ({
      id: d.id,
      label: `${d.name} · ${fmt(d.totalMib / 1024, 1)} GiB`,
      badge: DEVICE_ROLE_BADGE[deviceRole(d, all)],
    })),
    ...missing.map((id) => ({ id, label: 'missing from --list-devices', badge: null })),
  ];
}

/** The -dev list once a device is checked (last, in the order checked) or unchecked. */
export const toggleDevice = (dev: readonly string[], id: string, on: boolean): string[] =>
  on ? [...dev, id] : dev.filter((x) => x !== id);

/** Run waits for a model, and for no run, launch or external server to be under way. */
export const runDisabled = (s: { live: unknown; launching: boolean; external: boolean; modelPath: string }) =>
  s.live !== null || s.launching || s.external || s.modelPath.trim() === '';

/** The profile the stop dialog names. */
export const confirmName = (state: ServerState | undefined): string =>
  state && 'profile' in state ? state.profile : 'the active profile';

/** A draft model picked: an empty spec type gets the one the draft calls for. */
export const draftPatch = (path: string, draftType: DraftType | null, specType: string): Partial<BenchForm> => ({
  draftPath: path,
  ...(specType.trim() === '' ? { specType: specTypeFor(draftType) } : {}),
});

/** A field of the form typed as text. */
export type TextKey = { [K in FormField]: BenchForm[K] extends string ? K : never }[FormField];

/** The id, value, invalid state and change handler of a text field of the form. */
export const fieldProps = (
  form: BenchForm,
  errors: Partial<Record<FormField, string>>,
  setForm: (patch: Partial<BenchForm>) => void,
  k: TextKey,
) => ({
  id: `bench-${k}`,
  value: form[k],
  'aria-invalid': errors[k] ? true : undefined,
  onChange: (e: { target: { value: string } }) => setForm({ [k]: e.target.value }),
});
