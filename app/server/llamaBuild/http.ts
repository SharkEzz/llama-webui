import { Api } from '@llama-webui/shared';
import { Effect, String as Str } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { LlamaRepo } from './LlamaRepo.ts';
import { readRequirements } from './requirements.ts';

/** `/api/llama-build/*`: the clone of llama.cpp, for the llama.cpp tab of the Settings page. */
export const LlamaBuildHandlers = HttpApiBuilder.group(
  Api,
  'llamaBuild',
  Effect.fn(function* (handlers) {
    const repo = yield* LlamaRepo;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof readRequirements>>>();
    return handlers
      .handle('status', () => repo.status)
      .handle('clone', () => repo.clone)
      .handle('check', ({ payload }) => repo.check(payload.force))
      .handle('commits', ({ query }) => repo.commits(query.to))
      .handle('tags', ({ query }) => repo.tags(Str.replace(/^b/, '')(query.q ?? '')))
      .handle('requirements', () => Effect.provideContext(readRequirements(repo.root), services));
  }),
);
