import { CmakeValues, type CmakeOption, issuesOf } from '@llama-webui/shared';
import { Result, Schema } from 'effect';
import { create } from 'zustand';

// The CMake options of a build, as a person changes them: only the values that differ from the defaults are kept.

export const OPTIONS_KEY = 'llama-webui:llama-build';

const decodeValues = Schema.decodeUnknownResult(CmakeValues);
const Stored = Schema.fromJsonString(Schema.Struct({ values: CmakeValues, jobs: Schema.NullOr(Schema.Int) }));
const decodeStored = Schema.decodeUnknownResult(Stored);

interface Preset {
  values: CmakeValues;
  /** How many compilers run at once; null for the server's choice. */
  jobs: number | null;
}

/** The preset as stored by the browser; a first visit, or anything unreadable, changes nothing. */
export const parseStored = (raw: string | null): Preset =>
  Result.getOrElse(decodeStored(raw), () => ({ values: {}, jobs: null }));

const stored = (): Preset => {
  try {
    return parseStored(localStorage.getItem(OPTIONS_KEY));
  } catch {
    return parseStored(null);
  }
};

/** What the next build is made with, kept by the browser from one visit to the next. */
export const useBuildPreset = create<Preset>()(stored);
useBuildPreset.subscribe(({ values, jobs }) => {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify({ values, jobs }));
  } catch {}
});

export const isOn = (value: string) => /^(1|ON|YES|TRUE|Y)$/i.test(value);

/** `values` with the option set to `value`, or without it once that is its default. */
export function withValue(values: CmakeValues, option: CmakeOption, value: string): CmakeValues {
  const { [option.name]: _, ...rest } = values;
  const same = option.type === 'BOOL' ? isOn(option.value) === isOn(value) : option.value === value;
  return same ? rest : { ...rest, [option.name]: value };
}

export function without(values: CmakeValues, name: string): CmakeValues {
  const { [name]: _, ...rest } = values;
  return rest;
}

/** The variables that are not options of this version: typed by hand, or gone from llama.cpp. */
export function otherValues(values: CmakeValues, options: ReadonlyArray<CmakeOption>): CmakeValues {
  const known = new Set(options.map((o) => o.name));
  return Object.fromEntries(Object.entries(values).filter(([name]) => !known.has(name)));
}

/** The options a search leaves; the advanced ones only when asked for, searched for or changed. */
export function shownOptions(
  options: ReadonlyArray<CmakeOption>,
  filter: { text: string; advanced: boolean; changed: boolean; values: CmakeValues },
): ReadonlyArray<CmakeOption> {
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter((option) => {
    const isChanged = Object.hasOwn(filter.values, option.name);
    if (filter.changed && !isChanged) return false;
    if (option.advanced && !filter.advanced && !isChanged && words.length === 0) return false;
    const text = `${option.name} ${option.help}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The values of an exported file (a JSON object, name to value), or why it is not one. */
export function parseExport(text: string): Result.Result<CmakeValues, string> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Result.fail('not a JSON file');
  }
  return Result.mapError(decodeValues(json), (e) => issuesOf(e.issue)[0]?.message ?? 'expected CMake options');
}
