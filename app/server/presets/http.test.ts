import { assert, describe, layer } from '@effect/vitest';
import { builtinPreset } from '@llama-webui/presets';
import { Preset, PresetEvaluation, PresetMachine } from '@llama-webui/shared';
import { Array as Arr, Effect, Layer, Option, Schema, String as Str } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { ServerTest } from '../testing/http.ts';
import { ServicesTest } from '../testing/services.ts';
import * as Tuning from '../testing/tuningHttp.ts';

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

    it.effect('the shipped preset “context” is read at its slug, beside the context of a machine (#176)', () =>
      Effect.gen(function* () {
        const res = yield* send('GET', '/api/tuning/presets/context');
        assert.strictEqual(res.status, 200);
        const preset = yield* Schema.decodeUnknownEffect(Preset)(res.json);
        assert.deepStrictEqual([preset.slug, preset.origin], ['context', 'shipped']);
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

  layer(Tuning.served, { excludeTestServices: true, buildPerTest: true })('on a machine and a model', (it) => {
    /** `POST /api/tuning/preset-evaluation` on the model `a.gguf` of the test's home. */
    const evaluate = Effect.fnUntraced(function* (body: { readonly source: string; readonly held?: boolean }) {
      yield* Tuning.noBinary;
      const modelPath = yield* Tuning.model('a.gguf');
      return yield* Tuning.ok(PresetEvaluation, 'POST', '/api/tuning/preset-evaluation', { ...body, modelPath });
    });

    it.effect('the context is what a preset reads before the estimate (#176)', () =>
      Effect.gen(function* () {
        yield* Tuning.noBinary;
        const path = yield* Tuning.model('a.gguf');
        const res = yield* Tuning.send('GET', `/api/tuning/preset-context?model=${encodeURIComponent(path)}`);
        assert.strictEqual(res.status, 200);
        assert.isTrue(Schema.is(PresetMachine)(res.json));
        const machine = yield* Schema.decodeUnknownEffect(PresetMachine)(res.json);
        assert.strictEqual(machine.model.name, 'a.gguf');
        assert.notProperty(res.json, 'estimate');
      }),
    );

    it.effect('evaluate answers every part of a preset that resolves (#176)', () =>
      Effect.gen(function* () {
        const source = `${builtinPreset('agent').source}\npin t = 4\nflag "--jinja"\n`;
        const e = yield* evaluate({ source });
        assert.deepStrictEqual(e.diagnostics, []);
        assert.strictEqual(e.objective?.ub, 2048);
        assert.deepStrictEqual(e.pins, { t: 4 });
        assert.deepStrictEqual(e.estimate?.emits.flags, [{ flag: '--jinja', value: null }]);
        assert.deepStrictEqual(e.estimate?.space.ub, [512, 2048]);
        assert.strictEqual(e.score, '0.6 * pp + 0.4 * tg');
      }),
    );

    it.effect('evaluate answers the diagnostics of a source that does not compile, and nothing else (#176)', () =>
      Effect.gen(function* () {
        const e = yield* evaluate({ source: 'preset "x"\nub = nope(1)' });
        assert.deepStrictEqual(
          Arr.map(e.diagnostics, (d) => [d.severity, d.line]),
          [['error', 2]],
        );
        assert.deepStrictEqual([e.objective, e.pins, e.estimate, e.score], [null, null, null, null]);
      }),
    );

    it.effect('evaluate answers the machine of a source that does not compile (#193)', () =>
      Effect.gen(function* () {
        const e = yield* evaluate({ source: 'preset "x"\nub = nope(1)' });
        assert.strictEqual(e.machine.model.name, 'a.gguf');
        assert.isNull(e.around);
      }),
    );

    it.effect('evaluate holds a preset to the list when asked (#176)', () =>
      Effect.gen(function* () {
        const source = 'preset "x"\nflag "--threads-batch" = 5000';
        const held = yield* evaluate({ source, held: true });
        assert.strictEqual(held.refusals.length, 1);
        assert.isNull(held.estimate);
        const free = yield* evaluate({ source });
        assert.deepStrictEqual(free.refusals, []);
        assert.isNotNull(free.estimate);
      }),
    );

    it.effect('the context of a model that is not there is the error of an estimate (#176)', () =>
      Effect.gen(function* () {
        yield* Tuning.noBinary;
        const home = yield* Tuning.Home;
        const gone = `${home}/models/gone.gguf`;
        const context = yield* Tuning.failure('GET', `/api/tuning/preset-context?model=${encodeURIComponent(gone)}`);
        const estimate = yield* Tuning.failure('POST', '/api/tuning/estimate', { modelPath: gone, preset: 'chat' });
        assert.deepStrictEqual([context.status, context._tag], [estimate.status, estimate._tag]);
        assert.deepStrictEqual([context.status, context._tag], [404, 'ModelNotFound']);
      }),
    );
  });
});
