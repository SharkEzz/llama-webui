// A llama.cpp of a test: a git repository on the disk that `LlamaRepo` clones, by git itself and without a network.
import { Context, Effect, FileSystem, Layer, String as Str } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { LlamaRepo } from '../llamaBuild/LlamaRepo.ts';

/** The folder of a test: `origin`, the llama.cpp it clones, `llama.cpp`, where the clone goes, and `bin`. */
export class Folder extends Context.Service<Folder, string>()('@llama-webui/app/server/testing/llamaOrigin/Folder') {}

export const FolderLive = FileSystem.FileSystem.pipe(
  Effect.flatMap((fs) => fs.makeTempDirectoryScoped({ prefix: 'lw-llama-build-' })),
  Layer.effect(Folder),
);

const HOUR = 3600_000;

/** The clone of `<folder>/origin`, by git itself. */
export const RepoLive = Folder.pipe(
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

/** `script` run by sh in the test's folder, git reading no configuration of the user's. */
export const sh = Effect.fnUntraced(function* (script: string) {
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
export const commit = (n: number, title: string, tag = true) =>
  `GIT_COMMITTER_DATE="${1798000000 + n} +0000" git -C origin commit -q --allow-empty -m "${title}"${
    tag ? `; git -C origin tag b${n}` : ''
  }`;
