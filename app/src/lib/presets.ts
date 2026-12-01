import type { Preset } from '@llama-webui/shared';
import { create } from 'zustand';
import { call } from './api';
import { debugStore } from './debug/stores';
import { useTuning } from './tuning';

interface PresetsStore {
  presets: ReadonlyArray<Preset>;
  loaded: boolean;
  /** The list again; a preset selected on the Tuning page that is no longer there gives way to `chat`. */
  reload: () => Promise<void>;
}

export const usePresets = create<PresetsStore>()((set) => ({
  presets: [],
  loaded: false,
  async reload() {
    const presets = await call((api) => api.presets.list());
    set({ presets, loaded: true });
    useTuning.getState().presetGone(presets.map((p) => p.slug));
  },
}));

/** The name of a preset, its slug when it is not listed. */
export const presetName = (presets: ReadonlyArray<Preset>, slug: string): string =>
  presets.find((p) => p.slug === slug)?.name ?? slug;

export type PresetBadge = 'dynamic' | 'imported' | 'invalid';

/** What the picker says of a preset: it reads the machine or the model, it came from a file, its source has an error. */
export function badgesOf(preset: Preset): ReadonlyArray<PresetBadge> {
  const badges: Array<PresetBadge> = [];
  if (preset.dynamic) badges.push('dynamic');
  if (preset.origin === 'file') badges.push('imported');
  if (preset.diagnostics.some((d) => d.severity === 'error')) badges.push('invalid');
  return badges;
}

/** A call, then the list again. */
async function reloading<A>(run: () => Promise<A>): Promise<A> {
  const out = await run();
  await usePresets.getState().reload();
  return out;
}

export const duplicatePreset = (slug: string) =>
  reloading(() => call((api) => api.presets.duplicate({ params: { slug } })));
export const removePreset = (slug: string) => reloading(() => call((api) => api.presets.remove({ params: { slug } })));
export const savePreset = (slug: string, source: string) =>
  reloading(() => call((api) => api.presets.update({ params: { slug }, payload: { source } })));
export const importPreset = (source: string) =>
  reloading(() => call((api) => api.presets.importOne({ payload: { source } })));
/** The text of a raw GitHub or gist link, read by the server for review: nothing is saved. */
export const fetchPreset = (url: string) => call((api) => api.presets.fetchOne({ payload: { url } }));

debugStore('presets', usePresets);
