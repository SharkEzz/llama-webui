import { WsMessage } from '@llama-webui/shared';
import { Option, Result, Schema } from 'effect';
import { create } from 'zustand';

export type WsStatus = 'connecting' | 'open' | 'closed';

interface WsState {
  status: WsStatus;
  lastMessage?: WsMessage;
  connect: () => void;
}

const BACKOFF_START_MS = 500;
const BACKOFF_MAX_MS = 10_000;

const decode = Schema.decodeUnknownResult(Schema.fromJsonString(WsMessage));

/**
 * A frame as a message of the push channel. What does not decode (not JSON, a type or a field this page does not
 * know: a page and a server of two versions) is none, and logged: a page that stops updating says nothing of why.
 */
export const decodeFrame = (frame: string): Option.Option<WsMessage> => {
  const decoded = decode(frame);
  if (Result.isSuccess(decoded)) return Option.some(decoded.success);
  // oxlint-disable-next-line no-console -- a message of the server that does not decode: the page has no other place to say why it stopped updating
  console.error('llama-webui: a message of the server does not decode', decoded.failure);
  return Option.none();
};

type Listener = (msg: WsMessage) => void;
const listeners = new Map<WsMessage['type'], Set<Listener>>();

/** Subscribes to WS messages of a given type. */
export function onWs<T extends WsMessage['type']>(
  type: T,
  fn: (msg: Extract<WsMessage, { type: T }>) => void,
): () => void {
  let set = listeners.get(type);
  if (!set) {
    set = new Set();
    listeners.set(type, set);
  }
  // The dispatch gives a set only the messages of its type: the guard tells the compiler so
  const isOfType = (msg: WsMessage): msg is Extract<WsMessage, { type: T }> => msg.type === type;
  const listener: Listener = (msg) => {
    if (isOfType(msg)) fn(msg);
  };
  set.add(listener);
  return () => set.delete(listener);
}

/** What a store follows of the channel: its status (`useWs`, or in a test a store of its own). */
export interface WsLike {
  getState: () => { readonly status: WsStatus };
  subscribe: (
    listener: (state: { readonly status: WsStatus }, prev: { readonly status: WsStatus }) => void,
  ) => () => void;
}

/** Runs `fn` each time the channel opens: what was pushed while it was down is read again. */
export const onOpen = (ws: WsLike, fn: () => void): (() => void) =>
  ws.subscribe((s, prev) => {
    if (s.status === 'open' && prev.status !== 'open') fn();
  });

/**
 * Runs `read` for a page that is shown; the returned function stops. With the channel open, at once; while it connects,
 * once it opens (one read on a cold load, after which no message is missed); with the channel down, at once (the page
 * shows the data or the failure without waiting). Then again on each reconnect.
 */
export const readWhileShown = (ws: WsLike, read: () => void): (() => void) => {
  let done = false;
  const readNow = () => {
    done = true;
    read();
  };
  if (ws.getState().status !== 'connecting') readNow();
  return ws.subscribe((s, prev) => {
    if (s.status === 'open' && prev.status !== 'open') readNow();
    // The first connection failed: read anyway, the page then says whether the server answers.
    else if (s.status === 'closed' && !done) readNow();
  });
};

let socket: WebSocket | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = BACKOFF_START_MS;
let started = false;

function wsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

/** Single WebSocket connection with automatic reconnect (backoff 500 ms × 2, capped at 10 s). */
export const useWs = create<WsState>()((set, get) => {
  const open = () => {
    retryTimer = undefined;
    // After the first drop we stay “closed” while retrying, to avoid flickering.
    if (get().status !== 'closed') set({ status: 'connecting' });
    const ws = new WebSocket(wsUrl());
    socket = ws;

    ws.addEventListener('open', () => {
      backoff = BACKOFF_START_MS;
      set({ status: 'open' });
    });
    ws.addEventListener('message', (event) => {
      const decoded = decodeFrame(String(event.data));
      if (Option.isNone(decoded)) return;
      const msg = decoded.value;
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' } satisfies WsMessage));
      set({ lastMessage: msg });
      for (const fn of listeners.get(msg.type) ?? []) fn(msg);
    });
    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      socket = undefined;
      set({ status: 'closed' });
      retryTimer = setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    });
    // An `error` event is always followed by `close`: nothing to do here.
  };

  return {
    status: 'connecting',
    connect() {
      if (started) return;
      started = true;
      open();
    },
  };
});

/** Label and color of the status dot. */
export const WS_STATUS_UI: Record<WsStatus, { label: string; tone: 'ok' | 'wait' | 'down' }> = {
  open: { label: 'Connected', tone: 'ok' },
  connecting: { label: 'Connecting…', tone: 'wait' },
  closed: { label: 'Disconnected', tone: 'down' },
};

// Avoids ghost sockets on hot reload.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (retryTimer) clearTimeout(retryTimer);
    const ws = socket;
    socket = undefined;
    ws?.close();
    started = false;
  });
}
