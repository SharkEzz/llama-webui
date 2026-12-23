import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { ModelCommits, ModelUpdate, ModelUpdates as ModelUpdatesReply } from '@llama-webui/shared';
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
import { sha256 } from '../downloads/hash.ts';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { writeGguf } from '../testing/gguf.ts';
import { ServerTest } from '../testing/http.ts';
import { type FakeHub, fakeHub, type HubCommitSpec } from '../testing/hub.ts';
import { FAKE, freePort } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { ModelSourcesRepo } from './ModelSourcesRepo.ts';

class Home extends Context.Service<Home, string>()('@llama-webui/app/server/models/ModelUpdates.test/Home') {}
class Hub extends Context.Service<Hub, FakeHub>()('@llama-webui/app/server/models/ModelUpdates.test/Hub') {}
/** The files a benchmark in progress opens, as the test sets them. */
class Benched extends Context.Service<Benched, Ref.Ref<ReadonlyArray<string>>>()(
  '@llama-webui/app/server/models/ModelUpdates.test/Benched',
) {}

const TestBench = Layer.effect(
  BenchRunner,
  Effect.gen(function* () {
    const runner = yield* BenchRunner;
    const benched = yield* Benched;
    return BenchRunner.of({ ...runner, files: Ref.get(benched) });
  }),
);

const Served = serve(ApiRoutes).pipe(
  Layer.provide(TestBench),
  Layer.provideMerge(Layer.effect(Benched, Ref.make<ReadonlyArray<string>>([]))),
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(
    ConfigProvider.layerAdd(
      Effect.gen(function* () {
        const home = yield* Home;
        const hub = yield* Hub;
        return ConfigProvider.fromUnknown({
          HOME: home,
          HF_ENDPOINT: hub.url,
          HF_TOKEN: '',
          HUGGING_FACE_HUB_TOKEN: '',
          HF_TOKEN_PATH: `${home}/no-token`,
        });
      }),
      { asPrimary: true },
    ),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.effect(
        Home,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return yield* fs.makeTempDirectoryScoped({ prefix: 'lw-updates-' });
        }),
      ),
      Layer.effect(Hub, fakeHub()),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const send = Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(path);
  const encoded = yield* encodeJson(body ?? null);
  const request = body === undefined ? base : HttpClientRequest.bodyText(base, encoded, 'application/json');
  const res = yield* client.execute(request);
  const text = yield* res.text;
  return { status: res.status, json: yield* parseJson(text) };
});

const updatesOf = Effect.fnUntraced(function* (method: 'GET' | 'POST') {
  const reply = yield* send(method, method === 'GET' ? '/api/models/updates' : '/api/models/updates/check');
  assert.strictEqual(reply.status, 200);
  return yield* Schema.decodeUnknownEffect(ModelUpdatesReply)(reply.json);
});
const list = updatesOf('GET');
const check = updatesOf('POST');
const statuses = (reply: ModelUpdatesReply) => Arr.map(reply.models, (m) => [m.repo, m.status] as const);

const hexOf = (bytes: Uint8Array): string => {
  const hash = sha256();
  hash.update(bytes);
  return hash.hex();
};

/** The bytes of a small GGUF; `name` is in its header (names of one length make files of one size). */
const gguf = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-gguf-' });
  yield* Effect.promise(() =>
    writeGguf(
      `${dir}/m.gguf`,
      {
        'general.architecture': { type: 'string', value: 'llama' },
        'general.name': { type: 'string', value: name },
        'llama.block_count': { type: 'u32', value: 1 },
      },
      [{ name: 'output.weight', shape: [8, 8], bytes: 64 }],
    ),
  );
  return yield* fs.readFile(`${dir}/m.gguf`);
}, Effect.scoped);

const commit = (n: number, date: string, files: ReadonlyArray<string> = []): HubCommitSpec => ({
  id: Str.repeat(40)(String(n)),
  title: `Commit ${n}`,
  author: 'alice',
  date,
  files,
});
const [C1, C2, C3] = [
  commit(1, '2026-01-01T00:00:00.000Z', ['Q4/m.gguf']),
  commit(2, '2026-02-01T00:00:00.000Z', ['Q4/m.gguf']),
  commit(3, '2026-03-01T00:00:00.000Z'),
];

/** Writes `bytes` at `rel` under the models folder; its path. */
const write = Effect.fnUntraced(function* (rel: string, bytes: Uint8Array) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const home = yield* Home;
  const file = paths.join(home, 'models', rel);
  yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
  yield* fs.writeFile(file, bytes);
  return file;
});

/** `write`, recorded as downloaded from `o/r` at commit 1. */
const downloaded = Effect.fnUntraced(function* (repoPath: string, bytes: Uint8Array) {
  const sources = yield* ModelSourcesRepo;
  const path = yield* write(`o/r/${repoPath}`, bytes);
  yield* sources.put({
    path,
    repo: 'o/r',
    revision: C1.id,
    repoPath,
    size: bytes.length,
    sha256: hexOf(bytes),
    mtime: null,
    downloadedAt: 1000,
  });
  return path;
});

const repoReads = Effect.map(Hub, (hub) =>
  Arr.map(
    Arr.filter(hub.requests(), (request) => request.route === 'repo'),
    (request) => request.url,
  ),
);

/** Waits (real time, 5 s at most) until `check` holds. */
const eventually = Effect.fnUntraced(function* <E, R>(holds: Effect.Effect<boolean, E, R>) {
  while (!(yield* holds)) yield* Effect.sleep('10 millis');
}, Effect.timeout('5 seconds'));

layer(Served, { excludeTestServices: true, buildPerTest: true })('model updates over HTTP', (it) => {
  it.effect('a new version of the same size is found, updated in place, then current without another request', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const hub = yield* Hub;
      const [old, next] = [yield* gguf('Tiny A'), yield* gguf('Tiny B')];
      assert.strictEqual(old.length, next.length);
      const path = yield* downloaded('Q4/m.gguf', old);
      hub.add({ id: 'o/r', sha: C1.id, files: { 'Q4/m.gguf': old }, commits: [C1] });
      const before = yield* list;
      assert.deepStrictEqual(statuses(before), [['o/r', 'current']]);
      // Read less than 6 h ago: the new commit is seen by a check only.
      hub.add({ id: 'o/r', sha: C3.id, files: { 'Q4/m.gguf': next }, commits: [C3, C2, C1] });
      const same = yield* list;
      assert.deepStrictEqual(statuses(same), [['o/r', 'current']]);
      const { checkedAt, models } = yield* check;
      assert.isNotNull(checkedAt);
      assert.deepStrictEqual(models, [
        {
          path,
          repo: 'o/r',
          url: `${hub.url}/o/r`,
          status: 'outdated',
          revision: C1.id,
          latest: C3.id,
          since: 1000,
          downloadBytes: next.length,
          restart: false,
          error: null,
        },
      ]);

      const history = yield* send('GET', `/api/models/commits?path=${encodeURIComponent(path)}`);
      const commits = yield* Schema.decodeUnknownEffect(ModelCommits)(history.json);
      assert.deepStrictEqual(
        [commits.repo, commits.more, Arr.map(commits.commits, (c) => [c.title, c.author, c.touchesModel])],
        [
          'o/r',
          false,
          [
            ['Commit 3', 'alice', false],
            ['Commit 2', 'alice', true],
          ],
        ],
      );

      const queued = yield* send('POST', '/api/models/update', { path });
      assert.strictEqual(queued.status, 202);
      yield* list.pipe(
        Effect.map((reply) => reply.models[0]?.status === 'current'),
        eventually,
      );
      const bytes = yield* fs.readFile(path);
      assert.strictEqual(hexOf(bytes), hexOf(next));
      const after = yield* list;
      assert.strictEqual(after.models[0]?.revision, C3.id);
      // The first look, the check, the update, and the queue reads nothing: three.
      const reads = yield* repoReads;
      assert.strictEqual(reads.length, 3);
      const again = yield* send('POST', '/api/models/update', { path });
      assert.deepStrictEqual(
        [again.status, again.json],
        [409, { _tag: 'ModelUpToDate', message: 'Already up to date' }],
      );
    }),
  );

  it.effect('the name of a folder goes to the Hub on a check only, never when the page opens', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const bytes = yield* gguf('Tiny A');
      yield* write('client/secret-project/m.gguf', bytes);
      yield* write('o/copied/m.gguf', bytes);
      hub.add({ id: 'o/copied', files: { 'm.gguf': bytes } });
      const opened = yield* list;
      assert.deepStrictEqual(opened, { checkedAt: null, models: [] });
      yield* Effect.map(repoReads, (reads) => assert.deepStrictEqual(reads, []));
      const checked = yield* check;
      // A folder no repository is named after is not a model of the Hub: nothing is said of it.
      assert.deepStrictEqual(statuses(checked), [['o/copied', 'unverified']]);
      yield* Effect.map(repoReads, (reads) => assert.strictEqual(reads.length, 2));
      const later = yield* list;
      assert.deepStrictEqual(statuses(later), [['o/copied', 'unverified']]);
      yield* Effect.map(repoReads, (reads) => assert.strictEqual(reads.length, 2));
    }),
  );

  it.effect('verify tells whether a file of the same size is the version of the Hub, and remembers it', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const [a, b] = [yield* gguf('Tiny A'), yield* gguf('Tiny B')];
      const same = yield* write('o/r/a.gguf', a);
      const other = yield* write('o/r/b.gguf', a);
      hub.add({ id: 'o/r', sha: C1.id, files: { 'a.gguf': a, 'b.gguf': b } });
      yield* check;
      const verify = (path: string) =>
        send('POST', '/api/models/verify', { path }).pipe(
          Effect.flatMap((reply) => Schema.decodeUnknownEffect(ModelUpdate)(reply.json)),
          Effect.map((update) => [update.status, update.revision]),
        );
      yield* Effect.map(verify(same), (told) => assert.deepStrictEqual(told, ['current', C1.id]));
      yield* Effect.map(verify(other), (told) => assert.deepStrictEqual(told, ['outdated', null]));
      const after = yield* list;
      assert.deepStrictEqual(statuses(after), [
        ['o/r', 'current'],
        ['o/r', 'outdated'],
      ]);
    }),
  );

  it.effect('the setting off: opening the page reads nothing, a check still does', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const settings = yield* SettingsRepo;
      const bytes = yield* gguf('Tiny A');
      yield* downloaded('Q4/m.gguf', bytes);
      hub.add({ id: 'o/r', files: { 'Q4/m.gguf': bytes } });
      yield* settings.patch({ checkModelUpdates: false });
      const off = yield* list;
      assert.deepStrictEqual(off, { checkedAt: null, models: [] });
      const checked = yield* check;
      assert.deepStrictEqual(statuses(checked), [['o/r', 'current']]);
    }),
  );

  it.effect('a repository that cannot be read: unavailable at first, then what it last said', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const bytes = yield* gguf('Tiny A');
      yield* downloaded('Q4/m.gguf', bytes);
      const gone = yield* list;
      assert.deepStrictEqual(statuses(gone), [['o/r', 'unavailable']]);
      assert.include(gone.models[0]?.error ?? '', 'not found on Hugging Face');
      hub.add({ id: 'o/r', files: { 'other.gguf': 'x' } });
      const removed = yield* check;
      assert.deepStrictEqual(statuses(removed), [['o/r', 'removed']]);
      hub.fail('repo', { status: 500 });
      const failing = yield* check;
      assert.deepStrictEqual(statuses(failing), [['o/r', 'removed']]);
      assert.isNotNull(failing.models[0]?.error);
    }),
  );

  it.effect('refusals: no such model, no repository, a benchmark on the model', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const benched = yield* Benched;
      const [old, next] = [yield* gguf('Tiny A'), yield* gguf('Tiny B')];
      const alone = yield* write('alone.gguf', old);
      const path = yield* downloaded('Q4/m.gguf', old);
      hub.add({ id: 'o/r', files: { 'Q4/m.gguf': next } });
      const update = (of: string) =>
        send('POST', '/api/models/update', { path: of }).pipe(Effect.map(({ status, json }) => [status, json]));
      yield* Effect.map(update('/nowhere.gguf'), (reply) =>
        assert.deepStrictEqual(reply, [404, { _tag: 'ModelNotFound', message: 'Model not found' }]),
      );
      yield* Effect.map(update(alone), (reply) =>
        assert.deepStrictEqual(reply, [
          404,
          { _tag: 'ModelUntracked', message: 'No Hugging Face repository is known for this model' },
        ]),
      );
      yield* Ref.set(benched, [path]);
      yield* Effect.map(update(path), (reply) =>
        assert.deepStrictEqual(reply, [409, { _tag: 'ModelInUse', message: 'A benchmark in progress uses it' }]),
      );
    }),
  );

  it.effect('a model updated while the server runs it asks for a restart', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const profiles = yield* ProfilesRepo;
      const settings = yield* SettingsRepo;
      const supervisor = yield* Supervisor;
      const [old, next] = [yield* gguf('Tiny A'), yield* gguf('Tiny B')];
      const path = yield* downloaded('Q4/m.gguf', old);
      hub.add({ id: 'o/r', files: { 'Q4/m.gguf': next } });
      yield* settings.patch({ binary: FAKE });
      const port = yield* freePort;
      const profile = yield* profiles.create({
        name: 'A',
        port,
        model: path,
        args: [],
        env: {},
      });
      const started = yield* send('POST', '/api/server/start', { profileId: profile.id });
      assert.strictEqual(started.status, 202);
      yield* supervisor.state.pipe(
        Effect.map((state) => state.kind === 'ready'),
        eventually,
      );
      const before = yield* list;
      assert.isFalse(before.models[0]?.restart);
      const queued = yield* send('POST', '/api/models/update', { path });
      assert.strictEqual(queued.status, 202);
      yield* list.pipe(
        Effect.map((reply) => reply.models[0]?.status === 'current'),
        eventually,
      );
      const after = yield* list;
      assert.isTrue(after.models[0]?.restart);
      yield* send('POST', '/api/server/stop');
    }),
  );

  it.effect('commits of a model of no known commit: those after its date', () =>
    Effect.gen(function* () {
      const hub = yield* Hub;
      const fs = yield* FileSystem.FileSystem;
      const bytes = yield* gguf('Tiny A');
      const path = yield* write('o/r/Q4/m.gguf', bytes);
      const mid = Date.UTC(2026, 0, 15) / 1000;
      yield* fs.utimes(path, mid, mid);
      hub.add({ id: 'o/r', files: { 'Q4/m.gguf': 'longer than it was, whatever the header' }, commits: [C3, C2, C1] });
      const history = yield* send('GET', `/api/models/commits?path=${encodeURIComponent(path)}`);
      const commits = yield* Schema.decodeUnknownEffect(ModelCommits)(history.json);
      assert.deepStrictEqual(
        Arr.map(commits.commits, (c) => c.id),
        [C3.id, C2.id],
      );
    }),
  );
});
