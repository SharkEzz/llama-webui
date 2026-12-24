import { assert, describe, it } from '@effect/vitest';
import { ConfigProvider, Effect, Layer, Metric, type Scope } from 'effect';
import type { HttpClient, HttpClientError } from 'effect/http';
import { HfHttp } from '../hf/HfHttp.ts';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import * as Otlp from '../runtime/Otlp.ts';
import { httpStub } from '../testing/llama.ts';

const withEnvironment = (env: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env }));

/** Whether each client accepts the self-signed certificate of an HTTPS stub, both built as `services`. */
const accepted = Effect.fnUntraced(function* (services: Layer.Layer<LlamaHttp | HfHttp>) {
  const stub = yield* httpStub((_req, res) => res.end('ok'), { https: true });
  const context = yield* Layer.build(services);
  const asked = (client: HttpClient.HttpClient.With<HttpClientError.HttpClientError, Scope.Scope>) =>
    client.get(stub.url).pipe(Effect.scoped, Effect.isSuccess);
  return yield* Effect.all({
    llama: Effect.flatMap(LlamaHttp, asked),
    hf: Effect.flatMap(HfHttp, asked),
  }).pipe(Effect.provideContext(context));
}, Effect.scoped);

describe('the HTTP clients built in one app', () => {
  it.live('each keeps its own settings, whichever is built first: only llama-server is trusted unchecked (#238)', () =>
    Effect.gen(function* () {
      const llamaFirst = yield* accepted(HfHttp.layer.pipe(Layer.provideMerge(LlamaHttp.layer)));
      const hfFirst = yield* accepted(LlamaHttp.layer.pipe(Layer.provideMerge(HfHttp.layer)));
      const together = yield* accepted(Layer.mergeAll(LlamaHttp.layer, HfHttp.layer));
      const expected = { llama: true, hf: false };
      assert.deepStrictEqual([llamaFirst, hfFirst, together], [expected, expected, expected]);
    }).pipe(withEnvironment({})),
  );

  it.live('the telemetry export refuses a self-signed collector, even built after the client of llama-server', () =>
    Effect.gen(function* () {
      const collector = yield* httpStub((_req, res) => res.end('{}'), { https: true });
      const exporting = Otlp.layer.pipe(Layer.provideMerge(LlamaHttp.layer));
      // The end of the layer flushes the span.
      yield* Layer.build(exporting).pipe(
        Effect.flatMap((context) => Effect.void.pipe(Effect.withSpan('exported'), Effect.provideContext(context))),
        Effect.scoped,
        withEnvironment({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }),
      );
      assert.strictEqual(collector.requests(), 0);
    }).pipe(Effect.provideService(Metric.MetricRegistry, new Map())),
  );
});
