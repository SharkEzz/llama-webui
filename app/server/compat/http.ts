import { Api } from '@llama-webui/shared';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { runCompat } from './Compat.ts';

/** `/api/compat/run`: the compatibility check of the Server page. */
export const CompatHandlers = HttpApiBuilder.group(
  Api,
  'compat',
  Effect.fn(function* (handlers) {
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof runCompat>>>();
    return handlers.handle('run', ({ payload }) => Effect.provideContext(runCompat(payload), services));
  }),
);
