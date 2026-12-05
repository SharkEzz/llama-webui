import { RequestErrors, RouteNotFound, requestInvalid } from '@llama-webui/shared';
import { Effect, type Layer, Metric } from 'effect';
import { HttpApiMiddleware } from 'effect/http-api';
import { HttpMetrics } from '../runtime/Metrics.ts';

/**
 * What a request that does not decode is answered: a path parameter is the 404 of an unknown route (`/api/profiles/abc`
 * names no profile), a payload, a query or a header the 400 `RequestInvalid` with every issue. A reply that does not
 * encode (`Body`, `ResponseHeaders`) is a bug of the server: it stays the 500 it is.
 */
export const RequestErrorsLive: Layer.Layer<RequestErrors> = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestErrors,
  (error) => {
    // Counted by the part that did not decode (`Body` and `ResponseHeaders`: a reply that does not encode).
    const counted = <E>(answer: Effect.Effect<never, E>) =>
      HttpMetrics.invalid.pipe(Metric.update(error.kind), Effect.andThen(answer));
    switch (error.kind) {
      case 'Params':
        return RouteNotFound.make({ message: 'Unknown route' }).pipe(Effect.fail, counted);
      case 'Payload':
      case 'Query':
      case 'Headers':
        return requestInvalid(error.cause.issue).pipe(Effect.fail, counted);
      default:
        return error.pipe(Effect.fail, counted);
    }
  },
);
