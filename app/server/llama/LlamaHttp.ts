import { Cause, Clock, Context, Duration, Effect, Exit, Layer, Metric, type Scope, String as Str } from 'effect';
import { HttpClient, type HttpClientError, HttpClientRequest, type HttpClientResponse } from 'effect/http';
import { ownClient } from '../http/ownClient.ts';
import { LlamaHttpMetrics, statusClass } from '../runtime/Metrics.ts';

/** A request counted and timed to its headers by the class of its status, `failed` or `aborted`. */
const measured = Effect.fnUntraced(function* <E, R>(
  request: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>,
) {
  const started = yield* Clock.currentTimeMillis;
  const exit = yield* Effect.exit(request);
  const ended = yield* Clock.currentTimeMillis;
  const kind = Exit.isSuccess(exit)
    ? statusClass(exit.value.status)
    : Cause.hasInterruptsOnly(exit.cause)
      ? 'aborted'
      : 'failed';
  yield* LlamaHttpMetrics.requests.pipe(Metric.withAttributes({ class: kind }), Metric.update(1));
  yield* LlamaHttpMetrics.duration.pipe(
    Metric.withAttributes({ class: kind }),
    Metric.update(Duration.millis(ended - started)),
  );
  return yield* exit;
});

/**
 * The HTTP client of every request to a llama-server: `node:http` on its own agent, so always direct (the proxy of the
 * environment is for the outside world), no keep-alive, and no time limit of its own (a model may stay silent for
 * minutes; each caller bounds what it waits for). Each request belongs to the scope of its caller, which aborts it when
 * it closes: a reply whose body is not read holds no socket. The certificate of a llama-server that speaks HTTPS is not
 * verified: it is the user's own, mostly self-signed, and the server is on this machine, where every request goes. Under its own tag: `HttpClient.HttpClient` is another
 * client's (the test server's in the HTTP tests, Hugging Face's at E6).
 */
export class LlamaHttp extends Context.Service<
  LlamaHttp,
  HttpClient.HttpClient.With<HttpClientError.HttpClientError, Scope.Scope>
>()('@llama-webui/app/server/llama/LlamaHttp') {
  static readonly layer: Layer.Layer<LlamaHttp> = HttpClient.HttpClient.pipe(
    Effect.map((client) => HttpClient.withScope(client).pipe(HttpClient.transform(measured))),
    Layer.effect(LlamaHttp),
    Layer.provide(ownClient({ keepAlive: false, rejectUnauthorized: false })),
  );
}

/** What an `Authorization` header can carry: printable ASCII. */
const HEADER_SAFE = /^[\x20-\x7e]+$/;

/**
 * The client that sends `apiKey` (`Authorization: Bearer …`) with each request, for the code that asks a llama-server
 * started with one: `Effect.updateService(LlamaHttp, keyed(apiKey))`, or `Stream.updateService`. `/health` is asked
 * without it: llama-server serves it to anyone, and it is what tells a llama-server from another service on the port.
 * Without a key, or with one a header cannot carry, the client is left as it is: llama-server answers 401.
 */
export const keyed =
  (apiKey: string | null) =>
  (client: LlamaHttp['Service']): LlamaHttp['Service'] =>
    apiKey === null || !HEADER_SAFE.test(apiKey)
      ? client
      : HttpClient.mapRequest(client, (request) =>
          Str.endsWith('/health')(request.url) ? request : HttpClientRequest.bearerToken(request, apiKey),
        );
