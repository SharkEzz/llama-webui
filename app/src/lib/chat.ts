import {
  type Api,
  type ChatEvent,
  type ConversationDetail,
  type ConversationPatch,
  type ConversationSummary,
  defer,
} from '@llama-webui/shared';
import { Effect, Stream } from 'effect';
import type { HttpApiClient } from 'effect/http-api';
import { toast } from 'sonner';
import { create } from 'zustand';
import { errorMessage, errorTag, call as webCall, callStream as webCallStream } from './api';

/** Reply being written in the open conversation. */
export interface Streaming {
  conversationId: number;
  assistantId: number;
  content: string;
  reasoning: string;
}

interface ChatState {
  list: ReadonlyArray<ConversationSummary>;
  current: ConversationDetail | null;
  streaming: Streaming | null;
  /** Reads the list again; `quiet`, a failure is not said. */
  loadList: (quiet?: boolean) => Promise<void>;
  /** Opens a conversation and reattaches to its in-progress reply, if any. The last one asked for wins. */
  open: (id: number | null) => Promise<void>;
  /** After a lost connection: reads the conversation asked for again, which may never have been read. */
  reopen: () => Promise<void>;
  create: () => Promise<number>;
  patch: (p: ConversationPatch) => Promise<void>;
  rename: (id: number, title: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  /** Resolves once the reply starts (the server has the message), or with false: not sent, the error was shown. */
  send: (text: string) => Promise<boolean>;
  regenerate: () => Promise<void>;
  stop: () => Promise<void>;
}

/** A reply as an endpoint streams it: the events of the reply, or the endpoint's error. */
type ReplyCall = (api: HttpApiClient.ForApi<typeof Api>) => Effect.Effect<Stream.Stream<ChatEvent, unknown>, unknown>;

const replace = <A extends { readonly id: number }>(rows: ReadonlyArray<A>, row: A) =>
  rows.map((x) => (x.id === row.id ? row : x));

/** The calls the store makes: the web's, or in a test the same calls on a fake `fetch` (`makeCall(Api, fetchImpl)`). */
export interface ChatCalls {
  readonly call: typeof webCall;
  readonly callStream: typeof webCallStream;
}

/** The chat's store, making its calls through `calls`. */
export const makeChatStore = ({ call, callStream }: ChatCalls) =>
  create<ChatState>((set, get) => {
    /** Stream followed for the open conversation; aborting it does not stop generation on the server. */
    let follow: AbortController | null = null;
    /** The conversation last asked for, shown or not, and the number of that request: a later one makes it stale. */
    let wanted: number | null = null;
    let asked = 0;
    /** The last read has not answered yet. */
    let reading = false;

    /** Reads conversation `id` and shows it; one already shown stays when it cannot be read. */
    const load = async (id: number) => {
      wanted = id;
      asked += 1;
      const mine = asked;
      reading = true;
      follow?.abort();
      set({ streaming: null });
      try {
        const c = await call((api) => api.chat.get({ params: { id } }));
        if (mine !== asked) return;
        reading = false;
        set({ current: c });
        // A 204 (the reply ended meanwhile) is an empty stream: the saved state is reread.
        if (c.live)
          void consume(id, (api) =>
            api.chat.follow({ params: { id } }).pipe(Effect.map((answer) => answer ?? Stream.empty)),
          );
      } catch (e) {
        if (mine !== asked) return;
        reading = false;
        if (get().current?.id !== id) set({ current: null });
        toast.error(errorMessage(e));
      }
    };

    /** The answer of a read still awaited is dropped; whether there was one. */
    const dropRead = (): boolean => {
      const dropped = reading;
      asked += 1;
      reading = false;
      return dropped;
    };

    /** Shows `current` without a request; an answer still awaited is dropped. */
    const show = (current: ConversationDetail | null) => {
      wanted = current?.id ?? null;
      dropRead();
      follow?.abort();
      set({ current, streaming: null });
    };

    /**
     * Follows a stream: text accumulates and is pushed to the store only once per frame. `onStart`, for a reply the user
     * asked for: called when it starts.
     */
    const consume = async (conversationId: number, reply: ReplyCall, onStart?: () => void) => {
      follow?.abort();
      const ctl = new AbortController();
      follow = ctl;
      using _follow = defer(() => {
        if (follow === ctl) follow = null;
      });
      let pending = { content: '', reasoning: '' };
      let frame = 0;
      const flush = () => {
        frame = 0;
        const s = get().streaming;
        if (!s || s.conversationId !== conversationId) return;
        set({ streaming: { ...s, content: s.content + pending.content, reasoning: s.reasoning + pending.reasoning } });
        pending = { content: '', reasoning: '' };
      };
      // Typed by its assertion: set by `onEvent`, which a narrowing to `false` would not see
      let ended = false as boolean;
      let started = false as boolean;
      const onEvent = (e: ChatEvent) => {
        if (ctl.signal.aborted) return;
        const cur = get().current;
        if (e.type === 'start') {
          started = true;
          onStart?.();
          const listed = get().list.find((c) => c.id === conversationId);
          if (listed) set({ list: replace(get().list, { ...listed, live: true }) });
          if (cur?.id === conversationId) {
            // Regeneration: the last reply goes away (the server deleted it).
            const messages = e.user
              ? [...cur.messages]
              : cur.messages.slice(0, cur.messages.findLastIndex((m) => m.role === 'user') + 1);
            for (const m of [e.user, e.assistant]) if (m && !messages.some((x) => x.id === m.id)) messages.push(m);
            set({ current: { ...cur, messages, live: true } });
          }
          pending = { content: '', reasoning: '' };
          set({ streaming: { conversationId, assistantId: e.assistant.id, content: '', reasoning: '' } });
        } else if (e.type === 'delta') {
          pending.content += e.content ?? '';
          pending.reasoning += e.reasoning ?? '';
          frame ||= requestAnimationFrame(flush);
        } else {
          ended = true;
          cancelAnimationFrame(frame);
          frame = 0;
          if (cur?.id === conversationId)
            set({ current: { ...cur, messages: replace(cur.messages, e.message), live: false } });
          set({ streaming: null });
          // The first message gives the conversation its title (server side).
          void get()
            .loadList()
            .then(() => {
              const title = get().list.find((x) => x.id === conversationId)?.title;
              const c = get().current;
              if (title && c?.id === conversationId && c.title !== title) set({ current: { ...c, title } });
            });
        }
      };
      try {
        await callStream(reply, onEvent, { signal: ctl.signal });
        // Stream ended without “done” (server restarted or cut off), or nothing running (204): reread the saved state.
        if (!ended && !ctl.signal.aborted) {
          if (get().streaming?.conversationId === conversationId) set({ streaming: null });
          if (get().current?.id === conversationId) void load(conversationId);
        }
      } catch (e) {
        if (!ctl.signal.aborted) {
          if (get().streaming?.conversationId === conversationId) set({ streaming: null });
          // Connection lost: reread the saved state. Anything else, or a request that never reached the server: said.
          const lost = errorTag(e) === 'ApiUnreachable' && (started || onStart === undefined);
          if (!lost) toast.error(errorMessage(e));
          else if (get().current?.id === conversationId) void load(conversationId);
        }
      }
    };

    /**
     * Asks for a reply in conversation `id`; resolves once it starts, or with false when it does not. A read made before
     * would erase what it adds: its answer is dropped, and it is made again when no reply starts.
     */
    const ask = (id: number, reply: ReplyCall): Promise<boolean> => {
      const dropped = dropRead();
      const { promise, resolve } = Promise.withResolvers<boolean>();
      let started = false as boolean;
      void consume(id, reply, () => {
        started = true;
        resolve(true);
      }).then(() => {
        if (started) return;
        if (dropped && get().current?.id === id) void load(id);
        resolve(false);
      });
      return promise;
    };

    return {
      list: [],
      current: null,
      streaming: null,

      loadList: async (quiet = false) => {
        try {
          set({ list: await call((api) => api.chat.list()) });
        } catch (e) {
          if (!quiet) toast.error(errorMessage(e));
        }
      },

      open: async (id) => {
        if (id === null) {
          show(null);
          return;
        }
        const { current, streaming } = get();
        if (current?.id === id && (streaming?.conversationId === id || !current.live)) {
          // Back on the one shown: the answer for another, still awaited, is dropped.
          wanted = id;
          dropRead();
          return;
        }
        await load(id);
      },

      reopen: async () => {
        // A stream that still runs ends by itself, and rereads the conversation if it was cut.
        if (wanted !== null && follow === null) await load(wanted);
      },

      create: async () => {
        const c = await call((api) => api.chat.create({ payload: {} }));
        show(c);
        void get().loadList();
        return c.id;
      },

      patch: async (p) => {
        const cur = get().current;
        if (!cur) return;
        const c = await call((api) => api.chat.patch({ params: { id: cur.id }, payload: p }));
        if (get().current?.id === c.id)
          set({ current: { ...get().current!, ...c, messages: get().current!.messages } });
        if (p.title) void get().loadList();
      },

      rename: async (id, title) => {
        try {
          const c = await call((api) => api.chat.patch({ params: { id }, payload: { title } }));
          const cur = get().current;
          if (cur?.id === id) set({ current: { ...cur, title: c.title } });
          await get().loadList();
        } catch (e) {
          toast.error(errorMessage(e));
        }
      },

      remove: async (id) => {
        await call((api) => api.chat.remove({ params: { id } }));
        if (get().current?.id === id || wanted === id) show(null);
        await get().loadList();
      },

      send: async (text) => {
        const cur = get().current;
        if (!cur) return false;
        return ask(cur.id, (api) => api.chat.send({ params: { id: cur.id }, payload: { content: text } }));
      },

      regenerate: async () => {
        const cur = get().current;
        if (!cur) return;
        await ask(cur.id, (api) => api.chat.regenerate({ params: { id: cur.id } }));
      },

      stop: async () => {
        const cur = get().current;
        if (!cur) return;
        await call((api) => api.chat.stop({ params: { id: cur.id } })).catch((e: unknown) =>
          toast.error(errorMessage(e)),
        );
      },
    };
  });

export const useChat = makeChatStore({ call: webCall, callStream: webCallStream });
