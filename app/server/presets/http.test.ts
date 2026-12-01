import { assert, describe, layer } from '@effect/vitest';
import { builtinPreset } from '@llama-webui/presets';
import { Effect, Layer, Option, Schema, String as Str } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { ServerTest } from '../testing/http.ts';
import { ServicesTest } from '../testing/services.ts';

/** The API as the app serves it, on a real server. */
const Served = serve(ApiRoutes).pipe(Layer.provideMerge(ServicesTest), Layer.provideMerge(ServerTest));

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** The status, the headers, the text and (when it is JSON) the value of a raw reply. */
const send = Effect.fnUntraced(function* (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: string) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(path);
  const request = body === undefined ? base : HttpClientRequest.bodyText(base, body, 'application/json');
  const res = yield* client.execute(request);
  const text = yield* res.text;
  const isJson = Option.exists(Option.fromNullishOr(res.headers['content-type']), Str.startsWith('application/json'));
  const json: unknown = isJson && Str.isNonEmpty(text) ? yield* parseJson(text) : undefined;
  return { status: res.status, headers: res.headers, text, json };
});

const Refused = Schema.TaggedStruct('RequestInvalid', { message: Schema.String });
const Invalid = Schema.TaggedStruct('PresetInvalid', {
  message: Schema.String,
  diagnostics: Schema.Array(Schema.Struct({ message: Schema.String, severity: Schema.String })),
});

/** A JSON body as its schema writes it. */
const bodyOf = Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ source: Schema.String })));

/** `POST /api/tuning/presets` with this source. */
const create = (source: string) =>
  Effect.flatMap(bodyOf({ source }), (body) => send('POST', '/api/tuning/presets', body));

describe('PresetsApi', () => {
  layer(Served)('over HTTP', (it) => {
    it.effect('a source longer than the limit is a 400 RequestInvalid naming the source (#176)', () =>
      Effect.gen(function* () {
        const res = yield* create(Str.repeat(65_537)('x'));
        assert.strictEqual(res.status, 400);
        const refused = yield* Schema.decodeUnknownEffect(Refused)(res.json);
        assert.strictEqual(refused.message, 'Invalid data: a preset is at most 65536 characters (source)');
      }),
    );

    it.effect('a source with an error is a 422 PresetInvalid with its diagnostics (#176)', () =>
      Effect.gen(function* () {
        const res = yield* create('preset "Broken"\nub = nope(1)\n');
        assert.strictEqual(res.status, 422);
        const invalid = yield* Schema.decodeUnknownEffect(Invalid)(res.json);
        assert.isTrue(Str.startsWith('The preset has an error on line 2: ')(invalid.message), invalid.message);
        assert.strictEqual(invalid.diagnostics[0]?.severity, 'error');
      }),
    );

    it.effect('a slug that is not a preset reference is the unknown route (#176)', () =>
      Effect.gen(function* () {
        const res = yield* send('GET', '/api/tuning/presets/Bad_Slug');
        assert.strictEqual(res.status, 404);
        assert.deepStrictEqual(res.json, { _tag: 'RouteNotFound', message: 'Unknown route' });
      }),
    );

    it.effect('the export of a preset is its source as a text file named after its slug (#176)', () =>
      Effect.gen(function* () {
        const res = yield* send('GET', '/api/tuning/presets/agent/export');
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers['content-type'], 'text/plain; charset=utf-8');
        assert.strictEqual(res.headers['content-disposition'], "attachment; filename*=UTF-8''agent.preset");
        assert.strictEqual(res.text, builtinPreset('agent').source);
      }),
    );

    it.effect('a deletion answers 204, and a second one 404 PresetNotFound (#176)', () =>
      Effect.gen(function* () {
        const created = yield* create('preset "Gone"\nub = 512\n');
        assert.strictEqual(created.status, 201);
        const first = yield* send('DELETE', '/api/tuning/presets/gone');
        assert.strictEqual(first.status, 204);
        const second = yield* send('DELETE', '/api/tuning/presets/gone');
        assert.strictEqual(second.status, 404);
        assert.deepStrictEqual(second.json, { _tag: 'PresetNotFound', message: 'No preset “gone”' });
      }),
    );
  });
});
