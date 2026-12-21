import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { HfGgufInfo, HfRepo, HfSearchHit, HfStatus } from '@llama-webui/shared';
import {
  Array as Arr,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  String as Str,
} from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { type FakeTensor, type KvValue, writeGguf } from '../testing/gguf.ts';
import { ServerTest } from '../testing/http.ts';
import { type FakeHub, fakeHub } from '../testing/hub.ts';
import { ServicesTest } from '../testing/services.ts';

/** The home of the test (`HOME`): the models folder is the default `~/models` under it. */
class Home extends Context.Service<Home, string>()('@llama-webui/app/server/hf/http.test/Home') {}

/** The fake Hub of the test. */
class Hub extends Context.Service<Hub, FakeHub>()('@llama-webui/app/server/hf/http.test/Hub') {}

/** `org/repo`: three models (one split in two), two projectors and a README. */
const FILES = {
  'README.md': '# org/repo',
  'Model-Q4_K_M.gguf': Str.repeat(30)('q'),
  'Model-Q2_K.gguf': Str.repeat(20)('k'),
  'Q8_0/Model-Q8_0-00001-of-00002.gguf': Str.repeat(40)('1'),
  'Q8_0/Model-Q8_0-00002-of-00002.gguf': Str.repeat(40)('2'),
  'Model-BF16.gguf': Str.repeat(100)('b'),
  'mmproj-F16.gguf': Str.repeat(5)('m'),
  'mmproj-BF16.gguf': Str.repeat(6)('n'),
};

/**
 * `HOME` a temporary folder of the test's own, the Hub the fake one, no token (neither variable nor file); the rest of
 * the configuration as it is.
 */
const HubConfig = ConfigProvider.layerAdd(
  Effect.gen(function* () {
    const home = yield* Home;
    const hub = yield* Hub;
    return ConfigProvider.fromUnknown({
      HOME: home,
      HF_ENDPOINT: hub.url,
      // Blank, not empty: an empty value counts as unset, and the environment's token would be read.
      HF_TOKEN: ' ',
      HUGGING_FACE_HUB_TOKEN: ' ',
      HF_TOKEN_PATH: `${home}/no-token`,
    });
  }),
  { asPrimary: true },
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.effect(
        Home,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return yield* fs.makeTempDirectoryScoped({ prefix: 'lw-hf-' });
        }),
      ),
      Layer.effect(Hub, fakeHub({ repos: [{ id: 'org/repo', downloads: 7, files: FILES }] })),
    ),
  ),
);

/** The API as the app serves it, on a real server and the services of the app, a home of its own and the fake Hub. */
const Served = serve(ApiRoutes).pipe(
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(HubConfig),
  Layer.provideMerge(NodeServices.layer),
);

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** The status and (when it is JSON) the value of a raw GET. */
const get = Effect.fnUntraced(function* (path: string) {
  const client = yield* HttpClient.HttpClient;
  const res = yield* client.execute(HttpClientRequest.get(path));
  const text = yield* res.text;
  const isJson = Option.exists(Option.fromNullishOr(res.headers['content-type']), Str.startsWith('application/json'));
  const json: unknown = isJson && Str.isNonEmpty(text) ? yield* parseJson(text) : undefined;
  return { status: res.status, json };
});

/** A JSON reply as the schema reads it: a reply of another shape fails the test. */
const as = <A, I>(schema: Schema.Codec<A, I>, json: unknown) => Schema.decodeUnknownEffect(schema)(json);

/** Runs `effect` and checks what it succeeds with (`message` names the case). */
const equals = <A, E, R>(effect: Effect.Effect<A, E, R>, expected: A, message?: string) =>
  Effect.map(effect, (actual) => assert.deepStrictEqual(actual, expected, message));

/** Writes `text` at `rel` under the folder of `org/repo` (its folders made). */
const writeInRepo = Effect.fnUntraced(function* (rel: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const home = yield* Home;
  const file = paths.join(home, 'models', 'org', 'repo', rel);
  yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, text);
});

const u32 = (value: number): KvValue => ({ type: 'u32', value });
const str = (value: string): KvValue => ({ type: 'string', value });

/** A small dense model: 2 layers, 4 heads and 2 KV heads of 16, a 4096-token context. */
const DENSE_KV: Record<string, KvValue> = {
  'general.architecture': str('llama'),
  'general.name': str('Tiny'),
  'general.file_type': u32(15),
  'llama.block_count': u32(2),
  'llama.embedding_length': u32(64),
  'llama.attention.head_count': u32(4),
  'llama.attention.head_count_kv': u32(2),
  'llama.context_length': u32(4096),
  'llama.vocab_size': u32(100),
};
const DENSE_TENSORS: FakeTensor[] = [
  { name: 'token_embd.weight', shape: [64, 100], bytes: 6400 },
  { name: 'blk.0.attn_q.weight', shape: [64, 64], bytes: 4096 },
  { name: 'blk.1.attn_q.weight', shape: [64, 64], bytes: 4096 },
  { name: 'output.weight', shape: [64, 100], bytes: 6400 },
];
/** The f16 KV cache of the dense model at 4096 tokens: 2 layers × 2 heads × (16 + 16) × 2 bytes × 4096. */
const DENSE_KV_4K = 2 * 2 * (16 * 2 + 16 * 2) * 4096;

/** The bytes of a GGUF of `kv` and `tensors` (written in a temporary file, then read back). */
const ggufBytes = Effect.fnUntraced(function* (kv: Record<string, KvValue>, tensors: FakeTensor[]) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* fs.makeTempFileScoped({ suffix: '.gguf' });
  yield* Effect.promise(() => writeGguf(file, kv, tensors));
  return yield* fs.readFile(file);
}, Effect.scoped);

/**
 * `org/gguf` on the fake Hub: a dense model, the same split in two parts (one tensor each, the metadata in the first),
 * a projector, a model whose header is over 2 MB (a 3 MB chat template: several range requests), and a file that is
 * not a GGUF.
 */
const addGgufRepo = Effect.fnUntraced(function* () {
  const hub = yield* Hub;
  const dense = yield* ggufBytes(DENSE_KV, DENSE_TENSORS);
  const first = yield* ggufBytes({ ...DENSE_KV, 'split.count': u32(2) }, DENSE_TENSORS.slice(0, 2));
  const second = yield* ggufBytes({ 'split.count': u32(2) }, DENSE_TENSORS.slice(2));
  const projector = yield* ggufBytes({ 'general.architecture': str('clip'), 'general.type': str('mmproj') }, [
    { name: 'v.patch_embd.weight', shape: [16, 16], bytes: 512 },
  ]);
  const big = yield* ggufBytes(
    { ...DENSE_KV, 'tokenizer.chat_template': str(Str.repeat(3_000_000)('t')) },
    DENSE_TENSORS,
  );
  hub.add({
    id: 'org/gguf',
    files: {
      'Tiny-Q4_K_M.gguf': dense,
      'Q8_0/Tiny-Q8_0-00001-of-00002.gguf': first,
      'Q8_0/Tiny-Q8_0-00002-of-00002.gguf': second,
      'mmproj-Tiny-F16.gguf': projector,
      'Tiny-BF16.gguf': big,
      'Tiny-Q2_K.gguf': 'not a gguf',
    },
  });
  return { sha: hub.shaOf('org/gguf'), dense };
});

const ggufPath = (sha: string, key: string) =>
  `/api/hf/gguf?repo=org/gguf&revision=${sha}&key=${encodeURIComponent(key)}`;

layer(Served, { excludeTestServices: true, buildPerTest: true })('over HTTP', (it) => {
  it.effect('gguf reads the header of a variant from the Hub by range requests, then keeps it', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const { sha } = yield* addGgufRepo();
      const reply = yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
      assert.strictEqual(reply.status, 200);
      const info = yield* as(HfGgufInfo, reply.json);
      assert.deepStrictEqual(
        [info.source, info.kind, info.arch, info.name, info.quant, info.contextLength, info.blockCount],
        ['hub', 'model', 'llama', 'Tiny', 'Q4_K_M', 4096, 2],
      );
      assert.deepStrictEqual([info.headCount, info.headCountKv, info.vocabSize, info.tensorCount], [4, 2, 100, 4]);
      assert.deepStrictEqual(info.kv, [{ ctx: 4096, bytes: DENSE_KV_4K }]);
      assert.strictEqual(info.weights.embedBytes, 6400);
      assert.strictEqual(info.params, 64 * 100 * 2 + 64 * 64 * 2);
      // Each request a range, through the Hub's `resolve` to the CDN; nothing downloaded whole.
      const cdn = Arr.filter(hub.requests(), (r) => r.server === 'cdn');
      assert.isAbove(cdn.length, 0);
      assert.isTrue(Arr.every(cdn, (r) => /^bytes=\d+-\d+$/.test(r.headers.range ?? '')));
      const seen = hub.requests().length;
      // Kept: the same variant again asks nothing of the Hub.
      const again = yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
      assert.deepStrictEqual(again.json, reply.json);
      assert.strictEqual(hub.requests().length, seen);
    }),
  );

  it.effect('gguf reads every part of a split variant, a projector, and a header over several ranges', () =>
    Effect.gen(function* () {
      const { sha } = yield* addGgufRepo();
      const splitReply = yield* get(ggufPath(sha, 'Q8_0/Tiny-Q8_0-00001-of-00002.gguf'));
      const split = yield* as(HfGgufInfo, splitReply.json);
      assert.deepStrictEqual([split.arch, split.tensorCount, split.params], ['llama', 4, 64 * 100 * 2 + 64 * 64 * 2]);
      assert.strictEqual(split.weights.outputBytes, 6400);
      const projectorReply = yield* get(ggufPath(sha, 'mmproj-Tiny-F16.gguf'));
      const projector = yield* as(HfGgufInfo, projectorReply.json);
      assert.deepStrictEqual([projector.kind, projector.arch, projector.kv], ['mmproj', 'clip', []]);
      const bigReply = yield* get(ggufPath(sha, 'Tiny-BF16.gguf'));
      const big = yield* as(HfGgufInfo, bigReply.json);
      assert.deepStrictEqual([big.hasChatTemplate, big.tensorCount], [true, 4]);
    }),
  );

  it.effect('gguf reads a variant complete on disk from its file, without the CDN', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const { sha, dense } = yield* addGgufRepo();
      const home = yield* Home;
      const file = paths.join(home, 'models', 'org', 'gguf', 'Tiny-Q4_K_M.gguf');
      yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
      yield* fs.writeFile(file, dense);
      const reply = yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
      const info = yield* as(HfGgufInfo, reply.json);
      assert.deepStrictEqual([info.source, info.arch, info.kv], ['disk', 'llama', [{ ctx: 4096, bytes: DENSE_KV_4K }]]);
      assert.deepStrictEqual(
        Arr.filter(hub.requests(), (r) => r.server === 'cdn'),
        [],
      );
    }),
  );

  it.effect('gguf answers an unknown variant, a file that is not a GGUF, a whole file and a gated repo', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const { sha } = yield* addGgufRepo();
      yield* equals(get(ggufPath(sha, 'Nope.gguf')), {
        status: 404,
        json: { _tag: 'HfNotFound', message: 'No GGUF “Nope.gguf” in org/gguf' },
      });
      const broken = yield* get(ggufPath(sha, 'Tiny-Q2_K.gguf'));
      assert.strictEqual(broken.status, 502);
      assert.deepInclude(broken.json, { _tag: 'HfGgufUnreadable' });
      // A CDN that ignores the range: the file is not read whole.
      hub.fail('cdn', { status: 200, body: 'whole file' });
      yield* equals(get(ggufPath(sha, 'mmproj-Tiny-F16.gguf')), {
        status: 502,
        json: { _tag: 'HfUnreachable', message: 'Hugging Face sent the whole file instead of its header' },
      });
      // Not kept: the next read succeeds.
      const retried = yield* get(ggufPath(sha, 'mmproj-Tiny-F16.gguf'));
      assert.strictEqual(retried.status, 200);
      hub.add({ id: 'org/gated', gated: 'manual', files: { 'm.gguf': 'gguf' } });
      const gated = yield* get(`/api/hf/gguf?repo=org/gated&revision=${hub.shaOf('org/gated')}&key=m.gguf`);
      assert.strictEqual(gated.status, 403);
      assert.deepInclude(gated.json, { _tag: 'HfGated' });
    }),
  );

  it.effect('gguf refuses a header with an implausible block count, from the Hub or from disk', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const home = yield* Home;
      const huge = yield* ggufBytes({ ...DENSE_KV, 'llama.block_count': u32(100_000) }, DENSE_TENSORS);
      hub.add({ id: 'org/huge', files: { 'm.gguf': huge } });
      const read = get(`/api/hf/gguf?repo=org/huge&revision=${hub.shaOf('org/huge')}&key=m.gguf`);
      const refused = {
        status: 502,
        json: { _tag: 'HfGgufUnreadable', message: 'Unreadable GGUF m.gguf: implausible block count 100000' },
      };
      yield* equals(read, refused);
      const file = paths.join(home, 'models', 'org', 'huge', 'm.gguf');
      yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
      yield* fs.writeFile(file, huge);
      yield* equals(read, refused);
    }),
  );

  it.effect('gguf stops reading a range that goes on past 4 MiB, even one without a content-length', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const { sha } = yield* addGgufRepo();
      // No `content-length`: Node sends it chunked.
      hub.fail('cdn', {
        status: 206,
        headers: { 'content-range': 'bytes 0-1999999/9000000' },
        body: new Uint8Array(5 * 1024 * 1024),
      });
      yield* equals(get(ggufPath(sha, 'Tiny-Q4_K_M.gguf')), {
        status: 502,
        json: { _tag: 'HfUnreachable', message: 'Hugging Face sent more than the range asked for' },
      });
    }),
  );

  it.effect('gguf reads the file on disk when the Hub does not list the repository, without keeping it', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const { sha, dense } = yield* addGgufRepo();
      const home = yield* Home;
      const file = paths.join(home, 'models', 'org', 'gguf', 'Tiny-Q4_K_M.gguf');
      yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
      yield* fs.writeFile(file, dense);
      const listed = () => Arr.filter(hub.requests(), (r) => r.route === 'repo').length;
      const gone = { status: 404, headers: { 'x-error-code': 'RepoNotFound' } };
      // Unreachable, then removed: the file is there all the same.
      for (const fault of [{ drop: true }, gone] as const) {
        hub.fail('repo', fault);
        const reply = yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
        assert.strictEqual(reply.status, 200);
        const info = yield* as(HfGgufInfo, reply.json);
        assert.deepStrictEqual([info.source, info.arch], ['disk', 'llama']);
      }
      // Not checked against the commit, so not kept: the Hub is asked again, and its answer is.
      assert.strictEqual(listed(), 2);
      yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
      yield* get(ggufPath(sha, 'Tiny-Q4_K_M.gguf'));
      assert.strictEqual(listed(), 3);
      // Nothing on disk, or a key that leaves the folder: the Hub's own error.
      for (const key of ['mmproj-Tiny-F16.gguf', '../../m.gguf']) {
        hub.fail('repo', gone);
        const missing = yield* get(ggufPath(sha, key));
        assert.strictEqual(missing.status, 404);
        assert.deepInclude(missing.json, { _tag: 'HfNotFound' });
      }
    }),
  );

  it.effect('gguf with a revision that is not a commit is a 400 RequestInvalid, before the Hub', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      yield* equals(get('/api/hf/gguf?repo=org/gguf&revision=main&key=m.gguf'), {
        status: 400,
        json: {
          _tag: 'RequestInvalid',
          message: 'Invalid data: Commit sha expected (revision)',
          issues: [{ path: ['revision'], message: 'Commit sha expected' }],
        },
      });
      assert.deepStrictEqual(hub.requests(), []);
    }),
  );

  it.effect('repo answers the variants with their present state none, partial and complete, its url and dir', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const home = yield* Home;
      // Every file of Q4_K_M; one shard of two of Q8_0; BF16 at a wrong size; Q2_K only begun (`.part`).
      yield* writeInRepo('Model-Q4_K_M.gguf', FILES['Model-Q4_K_M.gguf']);
      yield* writeInRepo('Q8_0/Model-Q8_0-00001-of-00002.gguf', FILES['Q8_0/Model-Q8_0-00001-of-00002.gguf']);
      yield* writeInRepo('Model-BF16.gguf', 'short');
      yield* writeInRepo('Model-Q2_K.gguf.part', 'k');
      yield* writeInRepo('mmproj-BF16.gguf', FILES['mmproj-BF16.gguf']);
      const reply = yield* get('/api/hf/repo?id=org/repo');
      assert.strictEqual(reply.status, 200);
      const repo = yield* as(HfRepo, reply.json);
      assert.deepStrictEqual(
        [repo.id, repo.sha, repo.gated, repo.url, repo.dir],
        ['org/repo', hub.shaOf('org/repo'), false, `${hub.url}/org/repo`, `${home}/models/org/repo`],
      );
      assert.deepStrictEqual(
        Arr.map(repo.variants, (v) => [v.key, v.quant, v.totalBytes, v.present]),
        [
          ['Model-Q2_K.gguf', 'Q2_K', 20, 'partial'],
          ['Model-Q4_K_M.gguf', 'Q4_K_M', 30, 'complete'],
          ['Q8_0/Model-Q8_0-00001-of-00002.gguf', 'Q8_0', 80, 'partial'],
          ['Model-BF16.gguf', 'BF16', 100, 'partial'],
        ],
      );
      assert.deepStrictEqual(
        Arr.map(repo.projectors, (v) => [v.key, v.kind, v.present]),
        [
          ['mmproj-F16.gguf', 'mmproj', 'none'],
          ['mmproj-BF16.gguf', 'mmproj', 'complete'],
        ],
      );
      assert.deepStrictEqual(repo.variants[1]?.files, [
        {
          path: 'Model-Q4_K_M.gguf',
          size: 30,
          sha256: repo.variants[1]?.files[0]?.sha256 ?? '',
          state: 'complete',
          localBytes: 30,
        },
      ]);
      // Each file's state and its bytes on disk: a `.part`, a file at a wrong size, a shard of two.
      assert.deepStrictEqual(
        Arr.map(repo.variants, (v) => Arr.map(v.files, (f) => [f.path, f.state, f.localBytes])),
        [
          [['Model-Q2_K.gguf', 'begun', 1]],
          [['Model-Q4_K_M.gguf', 'complete', 30]],
          [
            ['Q8_0/Model-Q8_0-00001-of-00002.gguf', 'complete', 40],
            ['Q8_0/Model-Q8_0-00002-of-00002.gguf', 'absent', 0],
          ],
          [['Model-BF16.gguf', 'begun', 5]],
        ],
      );
      assert.match(repo.variants[1]?.files[0]?.sha256 ?? '', /^[0-9a-f]{64}$/);
      // The default branch, then the commit it answered.
      const pinned = yield* get(`/api/hf/repo?id=org/repo&revision=${repo.sha}`);
      assert.strictEqual(pinned.status, 200);
      const empty = yield* get('/api/hf/repo?id=org/repo&revision=');
      assert.strictEqual(empty.status, 200);
      assert.deepStrictEqual(
        Arr.map(
          Arr.filter(hub.requests(), (r) => r.route === 'repo'),
          (r) => r.url,
        ),
        [
          '/api/models/org/repo/revision/main?blobs=true',
          `/api/models/org/repo/revision/${repo.sha}?blobs=true`,
          '/api/models/org/repo/revision/main?blobs=true',
        ],
      );
      // A repository the Hub does not know.
      yield* equals(get('/api/hf/repo?id=org/missing'), {
        status: 404,
        json: {
          _tag: 'HfNotFound',
          message: 'org/missing not found on Hugging Face (or private (set HF_TOKEN or run `hf auth login`))',
        },
      });
    }),
  );

  it.effect('repo with an invalid id is a 400 RequestInvalid', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      for (const [query, id] of [
        ['?id=bad', 'bad'],
        ['?id=..%2Fx', '../x'],
        ['', ''],
      ] as const) {
        const message = `Invalid repository id: ${id}`;
        yield* equals(
          get(`/api/hf/repo${query}`),
          {
            status: 400,
            json: {
              _tag: 'RequestInvalid',
              message: `Invalid data: ${message} (id)`,
              issues: [{ path: ['id'], message }],
            },
          },
          query,
        );
      }
      assert.deepStrictEqual(hub.requests(), []);
    }),
  );

  it.effect('repo of a renamed repository answers the new id, its page and its folder', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const home = yield* Home;
      hub.add({ id: 'org/renamed', files: FILES });
      hub.fail('repo', { status: 307, headers: { location: '/api/models/org/renamed/revision/main?blobs=true' } });
      const reply = yield* get('/api/hf/repo?id=org/repo');
      assert.strictEqual(reply.status, 200);
      const repo = yield* as(HfRepo, reply.json);
      assert.deepStrictEqual(
        [repo.id, repo.sha, repo.url, repo.dir],
        ['org/renamed', hub.shaOf('org/renamed'), `${hub.url}/org/renamed`, `${home}/models/org/renamed`],
      );
    }),
  );

  it.effect('repo of a gated repository is a 403 HfGated', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      hub.fail('repo', { status: 403, headers: { 'x-error-code': 'GatedRepo' } });
      yield* equals(get('/api/hf/repo?id=org/repo'), {
        status: 403,
        json: {
          _tag: 'HfGated',
          message: 'org/repo is gated: accept its license on Hugging Face (set HF_TOKEN or run `hf auth login`)',
        },
      });
    }),
  );

  it.effect('search refuses an empty or a 201-character text with a 400', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const message = 'Search text expected (200 characters at most)';
      for (const query of ['', '?q=', '?q=%20%20', `?q=${Str.repeat(201)('a')}`]) {
        yield* equals(
          get(`/api/hf/search${query}`),
          {
            status: 400,
            json: {
              _tag: 'RequestInvalid',
              message: `Invalid data: ${message} (q)`,
              issues: [{ path: ['q'], message }],
            },
          },
          query,
        );
      }
      assert.deepStrictEqual(hub.requests(), []);
      // 200 characters are a search; the text is trimmed.
      yield* equals(get(`/api/hf/search?q=${Str.repeat(200)('a')}`), { status: 200, json: [] });
      const reply = yield* get('/api/hf/search?q=%20repo%20');
      assert.strictEqual(reply.status, 200);
      const hits = yield* as(Schema.Array(HfSearchHit), reply.json);
      assert.deepStrictEqual(
        Arr.map(hits, (hit) => hit.id),
        ['org/repo'],
      );
      const last = new URL(hub.requests()[1]?.url ?? '', hub.url);
      assert.strictEqual(last.searchParams.get('search'), 'repo');
    }),
  );

  it.effect('a client that leaves aborts the Hub call', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      hub.fail('search', { silence: true });
      const call = yield* Effect.forkChild(get('/api/hf/search?q=repo'));
      yield* hub.requested(1, 'search');
      yield* Fiber.interrupt(call);
      yield* hub.abandoned(1);
      assert.strictEqual(hub.aborted(), 1);
    }),
  );

  it.effect('status without a token asks nothing of the Hub', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const reply = yield* get('/api/hf/status');
      assert.strictEqual(reply.status, 200);
      yield* equals(as(HfStatus, reply.json), {
        token: null,
        user: null,
        tokenInvalid: false,
        endpoint: hub.url,
      });
      assert.deepStrictEqual(hub.requests(), []);
    }),
  );
});
