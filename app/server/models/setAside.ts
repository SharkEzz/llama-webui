import { Array as Arr, Effect, FileSystem, Layer, Option, Path, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { modelsRoot } from './access.ts';

const PREFIX = '.';
const SUFFIX = '.llama-webui-deleting';

/** Where a deletion sets `file` aside before it removes it: a hidden name next to it, which no scan lists as a model. */
export const asideOf: {
  (file: string): (paths: Path.Path) => string;
  (paths: Path.Path, file: string): string;
} = dual(2, (paths: Path.Path, file: string): string =>
  paths.join(paths.dirname(file), `${PREFIX}${paths.basename(file)}${SUFFIX}`),
);

/** The name of the file set aside as `name`; none for any other file. */
const originalOf = (name: string): Option.Option<string> => {
  if (!Str.startsWith(PREFIX)(name) || !Str.endsWith(SUFFIX)(name)) return Option.none();
  return Option.liftPredicate(Str.slice(PREFIX.length, -SUFFIX.length)(name), Str.isNonEmpty);
};

/**
 * The files under `root` a deletion had set aside when llama-webui was killed get their names back: the model is listed
 * again (in part when some of its files were removed already) and can be deleted again, where its files would stay on the disk unseen. One whose
 * name is taken since is removed: it was to be deleted. Hidden folders and links to folders are left out, as in a scan.
 */
export const restoreSetAside = Effect.fn('models.restoreSetAside')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const restore = Effect.fnUntraced(function* (dir: string, aside: string, name: string) {
    const moved = paths.join(dir, aside);
    const file = paths.join(dir, name);
    const taken = yield* fs.exists(file);
    yield* taken ? fs.remove(moved, { force: true }) : fs.rename(moved, file);
    yield* Effect.logWarning(
      `[llama-webui] ${file}: its deletion was cut short, ${taken ? 'the old file is removed' : 'the file is back'}`,
    );
  });

  const walk = (dir: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const entries = yield* fs
        .readDirectoryEntries(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<FileSystem.DirectoryEntry> => []));
      for (const { name, type } of entries) {
        const original = originalOf(name);
        if (Option.isSome(original) && type !== 'Directory') {
          yield* restore(dir, name, original.value).pipe(
            Effect.catch((error) => Effect.logWarning(`[llama-webui] ${name} was left aside: ${error.message}`)),
          );
        }
      }
      const folders = Arr.filter(entries, ({ name, type }) => type === 'Directory' && !Str.startsWith('.')(name));
      yield* Effect.forEach(folders, ({ name }) => walk(paths.join(dir, name)), { discard: true });
    });

  yield* walk(root);
});

/** The longest a start waits for the models folder: a network disk may not answer. */
const TIMEOUT = '2 seconds';

/** `restoreSetAside` of the models folder at each start, before a request can delete a model. */
export const SetAsideRestored = Layer.effectDiscard(
  modelsRoot.pipe(
    Effect.flatMap(({ dir }) => restoreSetAside(dir)),
    Effect.timeoutOption(TIMEOUT),
  ),
);
