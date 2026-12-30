import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { LlamaBuildStatus, LlamaCommits, LlamaRequirements } from '@llama-webui/shared';
import { Array as Arr, Context, Effect, FileSystem, Layer, Schema, String as Str } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { ApiRoutes, serve } from '../http/HttpLive.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { ServerTest } from '../testing/http.ts';
import { ServicesTest } from '../testing/services.ts';
import { LlamaRepo } from './LlamaRepo.ts';

/** The folder of a test: `origin`, the llama.cpp it clones, `llama.cpp`, where the clone goes, and `bin`. */
class Folder extends Context.Service<Folder, string>()('@llama-webui/app/server/llamaBuild/http.test/Folder') {}

const FolderLive = FileSystem.FileSystem.pipe(
  Effect.flatMap((fs) => fs.makeTempDirectoryScoped({ prefix: 'lw-llama-build-' })),
  Layer.effect(Folder),
);

const HOUR = 3600_000;

/** The clone of `<folder>/origin`, by git itself. */
const RepoLive = Folder.pipe(
  Effect.map((folder) =>
    LlamaRepo.layerWith({
      root: `${folder}/llama.cpp`,
      url: `file://${folder}/origin`,
      online: true,
      fresh: 6 * HOUR,
      failed: '1 minute',
    }),
  ),
  Layer.unwrap,
);

const served = serve(ApiRoutes).pipe(
  Layer.provide(RepoLive),
  Layer.provideMerge(ServicesTest),
  Layer.provideMerge(ServerTest),
  Layer.provideMerge(FolderLive),
  Layer.provideMerge(NodeServices.layer),
);

/** `script` run by sh in the test's folder, git reading no configuration of the user's. */
const sh = Effect.fnUntraced(function* (script: string) {
  const folder = yield* Folder;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const name = { GIT_AUTHOR_NAME: 'Ann', GIT_COMMITTER_NAME: 'Ann' };
  const email = { GIT_AUTHOR_EMAIL: 'ann@example.com', GIT_COMMITTER_EMAIL: 'ann@example.com' };
  const env = { ...name, ...email, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const out = yield* spawner.string(
    ChildProcess.make('sh', ['-ec', script], { cwd: folder, env, extendEnv: true, stdin: 'ignore' }),
  );
  return Str.trim(out);
});

/** One commit of the origin, tagged with its build number unless `tag` is off. */
const commit = (n: number, title: string, tag = true) =>
  `GIT_COMMITTER_DATE="${1798000000 + n} +0000" git -C origin commit -q --allow-empty -m "${title}"${
    tag ? `; git -C origin tag b${n}` : ''
  }`;

/** A llama.cpp of four commits, the last one without a tag. */
const makeOrigin = sh(
  Arr.join(
    [
      'git init -q -b master origin',
      'git -C origin config uploadpack.allowFilter true',
      commit(1, 'llama : first'),
      commit(2, 'server : fix a crash (#12)'),
      commit(3, 'cuda, tests: faster (#13)'),
      commit(4, 'Add a model (#14)', false),
    ],
    '\n',
  ),
);

/** The `binary` setting on a llama-server built from commit `rev` of the origin (or from the hash given). */
const useBuild = Effect.fnUntraced(function* (n: number, hash?: string) {
  const folder = yield* Folder;
  const settings = yield* SettingsRepo;
  const id = hash ?? (yield* sh(`git -C origin rev-parse --short=9 b${n}`));
  yield* sh(
    `mkdir -p bin; printf '#!/bin/sh\\necho "version: 1 (build ${n}, commit ${id})"\\n' > bin/server-${n}; chmod +x bin/server-${n}`,
  );
  yield* settings.patch({ binary: `${folder}/bin/server-${n}` });
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const send = Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.make(method)(`/api/llama-build${path}`);
  const encoded = yield* encodeJson(body ?? null);
  const res = yield* client.execute(
    body === undefined ? base : HttpClientRequest.bodyText(base, encoded, 'application/json'),
  );
  return { status: res.status, json: yield* res.json };
});

const statusOf = Effect.fnUntraced(function* (method: 'GET' | 'POST', path: string, body?: unknown) {
  const reply = yield* send(method, path, body);
  assert.strictEqual(reply.status, 200);
  return yield* Schema.decodeUnknownEffect(LlamaBuildStatus)(reply.json);
});
const status = statusOf('GET', '');
const clone = statusOf('POST', '/clone');
const check = (force: boolean) => statusOf('POST', '/check', { force });
const commits = Effect.fnUntraced(function* (query = '') {
  const reply = yield* send('GET', `/commits${query}`);
  assert.strictEqual(reply.status, 200);
  return yield* Schema.decodeUnknownEffect(LlamaCommits)(reply.json);
});

/** The clone last heard from GitHub 7 hours ago. */
const age = sh('touch -d "7 hours ago" llama.cpp/repo/.git/llama-webui-checked');

layer(served, { excludeTestServices: true, buildPerTest: true })('/api/llama-build', (it) => {
  it.effect('before a clone, only the build in use is known, and a check asks nothing (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* useBuild(2);
      const before = yield* status;
      assert.deepInclude(before, { cloned: false, current: null, latest: null, behind: null, checkedAt: null });
      assert.match(before.build ?? '', /^b2 \([0-9a-f]{9}\)$/);
      const checked = yield* check(true);
      assert.deepStrictEqual(checked, before);
      for (const path of ['/commits', '/tags']) {
        const refused = yield* send('GET', path);
        assert.strictEqual(refused.status, 409);
        assert.deepInclude(refused.json, { _tag: 'LlamaRepoMissing' });
      }
    }),
  );

  it.effect('a clone places the build in use against the last commit (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* useBuild(2);
      const cloned = yield* clone;
      assert.deepInclude(cloned, { cloned: true, behind: 2, busy: null, error: null });
      assert.deepInclude(cloned.current, { number: 2, tag: 'b2', title: 'server : fix a crash (#12)' });
      assert.deepInclude(cloned.latest, { number: 4, tag: null, at: 1798000004000 });
      assert.isNotNull(cloned.checkedAt);
      // Again: the clone is there, nothing is done.
      const again = yield* clone;
      assert.deepStrictEqual(again, cloned);
    }),
  );

  it.effect('a clone that fails says why, leaves nothing, and can be made again (#253)', () =>
    Effect.gen(function* () {
      const failed = yield* send('POST', '/clone');
      assert.strictEqual(failed.status, 502);
      assert.deepInclude(failed.json, { _tag: 'GitFailed' });
      const after = yield* status;
      assert.deepInclude(after, { cloned: false, busy: null });
      yield* makeOrigin;
      // What a clone cut short by a kill leaves.
      yield* sh('mkdir -p llama.cpp/repo/.git; touch llama.cpp/repo/.git/HEAD');
      const cloned = yield* clone;
      assert.deepInclude(cloned, { cloned: true });
    }),
  );

  it.effect('without force, a check waits 6 hours and follows the setting (#253)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      yield* makeOrigin;
      yield* useBuild(2);
      yield* clone;
      yield* sh(commit(5, 'vulkan : new (#15)'));
      const fresh = yield* check(false);
      assert.strictEqual(fresh.behind, 2);
      yield* age;
      yield* settings.patch({ checkLlamaUpdates: false });
      const off = yield* check(false);
      assert.strictEqual(off.behind, 2);
      yield* settings.patch({ checkLlamaUpdates: true });
      const old = yield* check(false);
      assert.deepInclude(old, { behind: 3, error: null });
      assert.deepInclude(old.latest, { number: 5, tag: 'b5' });
      yield* sh(commit(6, 'vulkan : newer (#16)'));
      const forced = yield* check(true);
      assert.strictEqual(forced.behind, 4);
    }),
  );

  it.effect('a check that fails keeps what the clone knew, and a good one clears the error (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* useBuild(2);
      yield* clone;
      yield* sh('mv origin moved');
      const failed = yield* check(true);
      assert.deepInclude(failed, { cloned: true, behind: 2 });
      assert.isNotNull(failed.error);
      yield* sh('mv moved origin');
      const back = yield* check(true);
      assert.isNull(back.error);
    }),
  );

  it.effect('the commits go to the latest, to a tag, or back to an older one (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* useBuild(2);
      yield* clone;
      const latest = yield* commits();
      assert.deepInclude(latest, { older: false, total: 2 });
      assert.deepStrictEqual(
        Arr.map(latest.commits, ({ title, areas, pr, tag, author }) => ({ title, areas, pr, tag, author })),
        [
          { title: 'Add a model (#14)', areas: [], pr: 14, tag: null, author: 'Ann' },
          { title: 'cuda, tests: faster (#13)', areas: ['cuda', 'tests'], pr: 13, tag: 'b3', author: 'Ann' },
        ],
      );
      const tagged = yield* commits('?to=b3');
      assert.deepStrictEqual([tagged.older, tagged.total, tagged.to.number], [false, 1, 3]);
      const same = yield* commits('?to=b2');
      assert.deepInclude(same, { older: false, total: 0, commits: [] });
      const back = yield* commits('?to=b1');
      assert.deepInclude(back, { older: true, total: 1 });
      assert.strictEqual(back.commits[0]?.tag, 'b2');
      const unknown = yield* send('GET', '/commits?to=b99');
      assert.strictEqual(unknown.status, 404);
      assert.deepInclude(unknown.json, { _tag: 'LlamaTagNotFound' });
      const option = yield* send('GET', '/commits?to=--all');
      assert.strictEqual(option.status, 400);
    }),
  );

  it.effect('a build whose commit is not in llama.cpp has no commits to list (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* useBuild(9, 'abcdef123');
      const cloned = yield* clone;
      assert.deepInclude(cloned, { build: 'b9 (abcdef123)', current: null, behind: null });
      const refused = yield* send('GET', '/commits');
      assert.strictEqual(refused.status, 409);
      assert.deepInclude(refused.json, { _tag: 'LlamaBuildUnknown' });
    }),
  );

  it.effect('the tags are searched by the start of their number, newest first (#253)', () =>
    Effect.gen(function* () {
      yield* makeOrigin;
      yield* sh('git -C origin tag b10 b1; git -C origin tag b12-rc b1; git -C origin tag v1 b1');
      yield* clone;
      const tagsOf = Effect.fnUntraced(function* (query: string) {
        const reply = yield* send('GET', `/tags${query}`);
        assert.strictEqual(reply.status, 200);
        const found = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ tag: Schema.String })))(
          reply.json,
        );
        return Arr.map(found, ({ tag }) => tag);
      });
      const found = yield* Effect.forEach(['', '?q=b1', '?q=1'], tagsOf);
      assert.deepStrictEqual(found, [
        ['b10', 'b3', 'b2', 'b1'],
        ['b10', 'b1'],
        ['b10', 'b1'],
      ]);
    }),
  );

  it.effect('the requirements list the programs of a build and the disk space (#253)', () =>
    Effect.gen(function* () {
      const reply = yield* send('GET', '/requirements');
      assert.strictEqual(reply.status, 200);
      const { tools, neededBytes } = yield* Schema.decodeUnknownEffect(LlamaRequirements)(reply.json);
      assert.deepStrictEqual(
        Arr.map(tools, ({ id }) => id),
        ['git', 'cmake', 'cc', 'cxx', 'ninja', 'make', 'ccache', 'nvcc'],
      );
      assert.isAbove(neededBytes, 0);
    }),
  );
});
