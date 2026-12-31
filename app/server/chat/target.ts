import { activeProfileId, servesRequests } from '@llama-webui/shared';
import { Effect, Option } from 'effect';
import { targetOf } from '../llama/probes.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';

/** The llama-server a reply is asked of. */
export interface ChatTarget {
  /** The `--host` of the server; null for an external server, reached on loopback. */
  readonly host: string | null;
  readonly port: number;
  /** It speaks HTTPS, else plain HTTP. */
  readonly https: boolean;
  /** Its `--api-prefix`, before the path of every request; empty without one. */
  readonly prefix: string;
  /** The API key it asks for, null without one. */
  readonly apiKey: string | null;
  /** The profile it runs, null for an external server. */
  readonly profileId: number | null;
  /** The model it was launched with (the profile may name another one since), null for an external server. */
  readonly modelPath: string | null;
}

/** The model of the server llama-webui runs, when it runs profile `id`: the one it was launched with. */
export const launchedModel = Effect.fn('chat.launchedModel')(function* (id: number) {
  const supervisor = yield* Supervisor;
  const state = yield* supervisor.state;
  if (activeProfileId(state) !== id) return Option.none<string>();
  const last = yield* supervisor.lastCommand;
  return last.pipe(
    Option.filter((cmd) => cmd.profileId === id),
    Option.map((cmd) => cmd.modelPath),
  );
});

/**
 * The llama-server that answers the chat: the managed one once it is `ready`, `sleeping` (sending a request wakes
 * llama-server automatically) or waking up (llama-server queues the request until its model is back), an external one
 * on loopback at its port (no profile, no model), else none.
 */
export const chatTarget: Effect.Effect<Option.Option<ChatTarget>, never, Supervisor> = Effect.gen(function* () {
  const supervisor = yield* Supervisor;
  const state = yield* supervisor.state;
  if (state.kind === 'external') {
    const apiKey = yield* supervisor.apiKey;
    return Option.some({ ...targetOf(state), host: null, apiKey, profileId: null, modelPath: null });
  }
  if (!servesRequests(state)) return Option.none();
  const modelPath = yield* launchedModel(state.profileId).pipe(Effect.map(Option.getOrNull));
  const apiKey = yield* supervisor.apiKey;
  return Option.some({ ...targetOf(state), host: state.host, apiKey, profileId: state.profileId, modelPath });
}).pipe(Effect.withSpan('chat.chatTarget'));
