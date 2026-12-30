import type { ServerProps } from '@llama-webui/shared';
import { call } from './api';
import { useMonitor } from './monitor';
import { useServer } from './server';

export type { ServerProps };

/** GET /api/server/props: llama-server's /props, the fields the app reads typed (`ServerProps`). */
export const getServerProps = (): Promise<ServerProps> => call((api) => api.server.props());

/** Whether the external server is loaded, and how many times /props had to be asked again (`propsRetry`). */
export interface PropsRetry {
  readonly loaded: boolean;
  readonly n: number;
}

/** True while an external server has its model loaded, as the last tick of the monitor read on `/health`. */
export function useExternalLoaded(): boolean {
  const external = useServer((s) => s.view?.state.kind === 'external');
  const healthy = useMonitor((s) => s.snapshot?.health === 'ok');
  return external && healthy;
}

/**
 * An external server found while it still loads answers 503 on /props, and nothing of its state changes when its load
 * ends. `n` grows each time it turns loaded while no /props is held (`missing`): a trigger to ask again. An answer of
 * `/health` missed by a tick turns it loaded again too, with the props held: nothing is asked again.
 */
export const propsRetry = (
  retry: PropsRetry,
  now: { readonly loaded: boolean; readonly missing: boolean },
): PropsRetry =>
  now.loaded === retry.loaded ? retry : { loaded: now.loaded, n: now.loaded && now.missing ? retry.n + 1 : retry.n };
