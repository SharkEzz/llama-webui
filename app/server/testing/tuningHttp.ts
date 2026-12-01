// The harness of the HTTP tests of the tuning: the routes on the services of the app with a runner that runs nothing,
// a home of the test's own (no llama.cpp, no model of the user's), GGUF models written there, raw requests.
import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert } from '@effect/vitest';
import {
  Array as Arr,
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Ref,
  Schema,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { Downloads } from '../downloads/Downloads.ts';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { type KvValue, writeGguf } from './gguf.ts';
import { ServerTest } from './http.ts';
import { ServicesWithoutBench } from './services.ts';

/** The home of the test (`HOME`, and `~/bin` the whole `PATH`): nothing of the user's is found or run. */
export class Home extends Context.Service<Home, string>()('@llama-webui/app/server/testing/tuningHttp/Home') {}

const homeConfig = ConfigProvider.layerAdd(
  Effect.map(Home, (home) => ConfigProvider.fromUnknown({ HOME: home, PATH: `${home}/bin` })),
  { asPrimary: true },
).pipe(
  Layer.provideMerge(
    Layer.effect(
      Home,
      Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped({ prefix: 'lw-tuning-http-' })),
    ),
  ),
);

/** Whether the runner says a benchmark runs. */
export class Busy extends Context.Service<Busy, Ref.Ref<boolean>>()(
  '@llama-webui/app/server/testing/tuningHttp/Busy',
) {}

/** A runner that runs nothing, busy when `Busy` says so. */
const StubRunner = Layer.effect(
  BenchRunner,
  Effect.gen(function* () {
    const busy = yield* Busy;
    const unused = Effect.die('not used by the test');
    return BenchRunner.of({
      busy: Ref.get(busy),
      live: Effect.succeed(null),
      sweepLive: Effect.succeed(null),
      files: Effect.succeed([]),
      start: () => unused,
      startSweep: () => unused,
      resume: () => unused,
      validate: () => unused,
      cancel: () => unused,
      cancelSweep: () => unused,
    });
  }),
).pipe(Layer.provideMerge(Layer.effect(Busy, Ref.make(false))));

/** The routes on the services of the app, the stub runner in place of the real one, a home of the test's own. */
export const served = serve(ApiRoutes).pipe(
  Layer.provideMerge(
    Downloads.layerWith({
      freeBytes: () => Effect.succeed(null),
      retryDelays: [],
      stall: '5 seconds',
      liveEvery: '0 millis',
    }),
  ),
  Layer.provideMerge(StubRunner),
  Layer.provideMerge(ServicesWithoutBench),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(homeConfig),
  Layer.provideMerge(NodeServices.layer),
);

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** The status and the JSON value of a request; `body` is sent as JSON. */
export const send = Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(path);
  const text = body === undefined ? undefined : yield* toJson(body);
  const request = text === undefined ? base : HttpClientRequest.bodyText(base, text, 'application/json');
  const res = yield* client.execute(request);
  const answer = yield* res.text;
  const json: unknown = Str.isNonEmpty(answer) ? yield* parseJson(answer) : undefined;
  return { status: res.status, json };
});

/** A 2xx reply as the schema reads it. */
export const ok = Effect.fnUntraced(function* <A, I>(
  schema: Schema.Codec<A, I>,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
) {
  const res = yield* send(method, path, body);
  assert.strictEqual(res.status, 200, `${method} ${path}`);
  return yield* Schema.decodeUnknownEffect(schema)(res.json);
});

const Failure = Schema.Struct({
  _tag: Schema.String,
  message: Schema.String,
  issues: Schema.Struct({ path: Schema.Array(Schema.Unknown) }).pipe(Schema.Array, Schema.optionalKey),
});

/** The status, `_tag` and `message` of an error reply, and the paths of its issues. */
export const failure = Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = yield* send(method, path, body);
  const { _tag, message, issues } = yield* Schema.decodeUnknownEffect(Failure)(res.json);
  return {
    status: res.status,
    _tag,
    message,
    paths: Arr.map(issues ?? [], (issue) => Arr.join(Arr.map(issue.path, String), '.')),
  };
});

const str = (value: string): KvValue => ({ type: 'string', value });
export const u32 = (value: number): KvValue => ({ type: 'u32', value });

export const MiB = 1024 ** 2;

/** A llama GGUF at `~/models/<name>` whose weights take `bytes`; its path. */
export const model = Effect.fnUntraced(function* (name: string, bytes = 256 * 1024, kv: Record<string, KvValue> = {}) {
  const home = yield* Home;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(home, 'models', name);
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  const quarter = Math.floor(bytes / 4);
  yield* Effect.promise(() =>
    writeGguf(
      file,
      {
        'general.architecture': str('llama'),
        'general.name': str(name),
        'llama.block_count': u32(2),
        'llama.embedding_length': u32(256),
        'llama.attention.head_count': u32(4),
        'llama.attention.head_count_kv': u32(4),
        'llama.context_length': u32(4096),
        ...kv,
      },
      [
        { name: 'token_embd.weight', shape: [256, 64], bytes: quarter },
        { name: 'blk.0.attn_q.weight', shape: [256, 256], bytes: quarter },
        { name: 'blk.1.attn_q.weight', shape: [256, 256], bytes: quarter },
        { name: 'output.weight', shape: [256, 64], bytes: quarter },
      ],
    ),
  );
  return file;
});

/** No llama.cpp under the test's home: llama-bench lists no device, the estimates plan on the CPU. */
export const noBinary = Effect.gen(function* () {
  const home = yield* Home;
  const settings = yield* SettingsRepo;
  yield* settings.patch({ binary: `${home}/bin/llama-server` });
});
