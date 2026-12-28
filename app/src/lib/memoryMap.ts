import type { MemoryMap, ServerState } from '@llama-webui/shared';
import { create } from 'zustand';
import { call as webCall } from './api';
import { onWs, useWs, type WsStatus } from './ws';

interface MemoryMapState {
  /** What the buffers of the loaded model hold; null when no model is loaded. */
  map: MemoryMap | null;
  /** The map was read at least once. */
  loaded: boolean;
  /** The last read failed. */
  error: boolean;
}

/** What the store follows of the push channel: its status (the web's `useWs`, or a store of a test). */
interface WsLike {
  getState: () => { readonly status: WsStatus };
  subscribe: (
    listener: (state: { readonly status: WsStatus }, prev: { readonly status: WsStatus }) => void,
  ) => () => void;
}

/** The calls and the channel the store uses: the web's, or in a test a fake `fetch` and a store of its own. */
export interface MemoryMapDeps {
  readonly call: typeof webCall;
  readonly ws: WsLike;
}

/** What of the server's state changes the map: the process, and whether it is ready (not its loading progress). */
const serverKey = (state: ServerState): string => `${state.kind} ${'pid' in state ? state.pid : ''}`;

/**
 * The memory map's store. Nothing of the map goes through the push channel: it is read while the page is shown
 * (`watch`), and again when the placement or the server changes and on each reconnect.
 */
export const makeMemoryMap = ({ call, ws }: MemoryMapDeps) => {
  const store = create<MemoryMapState>()(() => ({ map: null, loaded: false, error: false }));
  let requestSeq = 0;
  let server: string | null = null;

  const refresh = async (): Promise<void> => {
    const req = ++requestSeq;
    try {
      const map = await call((api) => api.memory.map());
      // A newer read is in flight: it wins.
      if (req === requestSeq) store.setState({ map, loaded: true, error: false });
    } catch {
      if (req === requestSeq) store.setState({ error: true });
    }
  };

  /** A `server-state` message. */
  const receiveServer = (state: ServerState): void => {
    const next = serverKey(state);
    if (next === server) return;
    server = next;
    void refresh();
  };

  /** Reads the map at once, or when the channel opens while it connects; then on each reconnect, until stopped. */
  const watch = (): (() => void) => {
    let read = false;
    const readNow = () => {
      read = true;
      void refresh();
    };
    if (ws.getState().status !== 'connecting') readNow();
    return ws.subscribe((s, prev) => {
      if (s.status === 'open' && prev.status !== 'open') readNow();
      else if (s.status === 'closed' && !read) readNow();
    });
  };

  return { store, refresh, receiveServer, watch };
};

const memoryMap = makeMemoryMap({ call: webCall, ws: useWs });

export const useMemoryMap = memoryMap.store;

/** Reads the map while the calling page is shown: call it in an effect, return what it returns. */
export function watchMemoryMap(): () => void {
  const stops = [
    onWs('placement', () => void memoryMap.refresh()),
    onWs('server-state', (m) => memoryMap.receiveServer(m.payload.state)),
    memoryMap.watch(),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/** The tensors of `layer`, or those outside the layers with null. */
export const readTensors = (layer: number | null) =>
  webCall((api) => api.memory.tensors({ query: layer === null ? {} : { layer } }));
