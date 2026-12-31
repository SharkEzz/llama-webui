import { Settings, SettingsInvalid, type SettingsPatched } from '@llama-webui/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { create } from 'zustand';
import { call, errorMessage, errorTag } from './api';

export type SettingsErrors = Partial<Record<keyof Settings, string>>;

/** A key of the settings (an issue's path names one, a patch holds only them). */
const isSetting = (key: string | undefined): key is keyof Settings =>
  key !== undefined && Object.hasOwn(Settings.fields, key);

/** The rejection of a patch, if it is `SettingsInvalid`: its fields' messages. */
const invalid = (e: unknown): SettingsInvalid | undefined =>
  errorTag(e) === 'SettingsInvalid' && e instanceof SettingsInvalid ? e : undefined;

/** What a save sends: the fields that change, and those that change inside `collectors` (the server merges them). */
export type SettingsPatch = Partial<Omit<Settings, 'collectors'>> & { collectors?: Partial<Settings['collectors']> };

/** A patch, or how to make it from the settings saved so far (a list where one entry changes). */
export type SettingsChange = SettingsPatch | ((saved: Settings) => SettingsPatch);

/** `hiddenGpus` with one card hidden or shown, over what is saved by then: another switch may just have changed it. */
export const gpuShown =
  (busId: string, shown: boolean): SettingsChange =>
  ({ hiddenGpus }) => {
    const others = hiddenGpus.filter((b) => b !== busId);
    return { hiddenGpus: shown ? others : [...others, busId] };
  };

interface SettingsState {
  /** The last settings read or saved; `null` until the first reply. */
  settings: Settings | null;
  /** Rereads the settings; a failure keeps the last ones and rejects. */
  load: () => Promise<void>;
  /** Saves a change and keeps the reply; a refused or failed one rejects. */
  patch: (change: SettingsChange) => Promise<SettingsPatched>;
}

/**
 * The settings, shared by the pages: read when the WebSocket opens (`AppLayout`), so a page opened later renders from
 * them right away, and a read that failed while the server was away is done again when it is back.
 *
 * The requests go one after the other: two changes made quickly are both kept, and no reply replaces a newer one.
 */
export const makeSettingsStore = (http: { call: typeof call }) => {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <A>(request: () => Promise<A>): Promise<A> => {
    const next = last.then(request);
    last = next.catch(() => {});
    return next;
  };
  return create<SettingsState>()((set, get) => {
    const read = async () => {
      const settings = await http.call((api) => api.settings.get());
      set({ settings });
      return settings;
    };
    return {
      settings: null,
      load: () =>
        inTurn(async () => {
          await read();
        }),
      patch: (change) =>
        inTurn(async () => {
          const payload = typeof change === 'function' ? change(get().settings ?? (await read())) : change;
          const patched = await http.call((api) => api.settings.patch({ payload }));
          const { warning: _warning, ...settings } = patched;
          set({ settings });
          return patched;
        }),
    };
  });
};

export const useSettings = makeSettingsStore({ call });

/**
 * Settings saved field by field (PATCH /api/settings): validation errors are kept per field, other errors are toasts.
 * `save` resolves to whether the patch was saved. `settings` is the shared store's, reread on mount.
 */
export function useSettingsEditor() {
  const settings = useSettings((s) => s.settings);
  const [errors, setErrors] = useState<SettingsErrors>({});

  useEffect(() => {
    useSettings
      .getState()
      .load()
      .catch((e: unknown) => toast.error(errorMessage(e)));
  }, []);

  const save = async (change: SettingsChange, o: { quiet?: boolean } = {}): Promise<boolean> => {
    let keys: (keyof Settings)[] = [];
    try {
      const { warning } = await useSettings.getState().patch((saved) => {
        const patch = typeof change === 'function' ? change(saved) : change;
        keys = Object.keys(patch).filter(isSetting);
        return patch;
      });
      if (warning !== undefined) toast.warning(warning);
      setErrors((e) => {
        const copy = { ...e };
        for (const k of keys) delete copy[k];
        return copy;
      });
      if (!o.quiet && warning === undefined) toast.success('Setting saved', { id: 'settings-saved' });
      return true;
    } catch (e) {
      const refused = invalid(e);
      if (refused && refused.issues.length > 0) {
        const next: SettingsErrors = {};
        for (const i of refused.issues) {
          // A path that names no setting shows nowhere
          const key = i.path[0];
          if (isSetting(key)) next[key] ??= i.message;
        }
        setErrors((old) => ({ ...old, ...next }));
      } else toast.error(errorMessage(e));
      return false;
    }
  };

  return { settings, errors, save };
}
