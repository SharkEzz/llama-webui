import { catalogFrom, type FlagCatalog, flagOf } from '@llama-webui/shared';
import { useEffect } from 'react';
import { create } from 'zustand';
import { call, errorMessage, errorTag } from './api';

interface FlagsStore {
  catalog: FlagCatalog | null;
  /** Why there is no catalogue: the message of `FlagsUnavailable` (`llama-server --help failed (<binary>)`), or of the call. */
  error: string | undefined;
  loading: boolean;
}

export const useFlagsStore = create<FlagsStore>()(() => ({ catalog: null, error: undefined, loading: false }));

/** What `/api/flags` last answered, as JSON: the same answer keeps the same catalog. */
let last = '';

/** Reads the catalog again; the one shown stays until the answer. One read at a time. */
export async function readFlags(): Promise<void> {
  if (useFlagsStore.getState().loading) return;
  useFlagsStore.setState({ loading: true });
  try {
    const answer = await call((api) => api.flags.get());
    const text = JSON.stringify(answer.flags);
    const known = text === last ? useFlagsStore.getState().catalog : null;
    last = text;
    const catalog = known ?? catalogFrom(answer.flags);
    useFlagsStore.setState({ catalog, error: undefined, loading: false });
  } catch (e) {
    // Without an answer of llama-webui, the binary may be the same: the catalog is kept.
    const catalog = errorTag(e) === 'ApiUnreachable' ? useFlagsStore.getState().catalog : null;
    useFlagsStore.setState({ catalog, error: catalog ? undefined : errorMessage(e), loading: false });
  }
}

/**
 * Flag catalog of the configured llama-server (`llama-server --help`, which the server runs again only for another
 * binary), or why there is none. Read each time a field that needs it appears: the binary may have changed meanwhile.
 */
export function useFlags(): { catalog: FlagCatalog | null; error: string | undefined } {
  const catalog = useFlagsStore((s) => s.catalog);
  const error = useFlagsStore((s) => s.error);
  useEffect(() => void readFlags(), []);
  return { catalog, error };
}

/**
 * Every name of a flag, from the catalog of `llama-server --help` (`-fa` and `--flash-attn`); without a catalog,
 * `mergeFlags` knows only `-c` and `--ctx-size` as the same flag.
 */
export function flagNames(catalog: FlagCatalog | null): ((flag: string) => ReadonlyArray<string>) | undefined {
  return catalog ? (flag) => flagOf(catalog, flag)?.names ?? [flag] : undefined;
}
