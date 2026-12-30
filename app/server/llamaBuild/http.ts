import { Api } from '@llama-webui/shared';
import { Effect, String as Str } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { LlamaBuilder } from './LlamaBuilder.ts';
import { LlamaRepo } from './LlamaRepo.ts';
import { readRequirements } from './requirements.ts';

/** `/api/llama-build/*`: the clone of llama.cpp and the builds made from it, for the llama.cpp tab of the Settings page. */
export const LlamaBuildHandlers = HttpApiBuilder.group(
  Api,
  'llamaBuild',
  Effect.fn(function* (handlers) {
    const repo = yield* LlamaRepo;
    const builder = yield* LlamaBuilder;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof readRequirements>>>();
    return handlers
      .handle('status', () => repo.status)
      .handle('clone', () => repo.clone)
      .handle('check', ({ payload }) => repo.check(payload.force))
      .handle('commits', ({ query }) => repo.commits(query.to))
      .handle('tags', ({ query }) => repo.tags(Str.replace(/^b/, '')(query.q ?? '')))
      .handle('requirements', () => Effect.provideContext(readRequirements(repo.root), services))
      .handle('options', ({ payload }) => builder.options(payload.to))
      .handle('importOptions', ({ payload }) => builder.importOptions(payload.to))
      .handle('run', () => builder.view)
      .handle('start', ({ payload }) => builder.start(payload))
      .handle('cancel', () => builder.cancel)
      .handle('builds', () => builder.builds)
      .handle('use', ({ params }) => builder.use(params.id))
      .handle('remove', ({ params }) => builder.remove(params.id));
  }),
);
