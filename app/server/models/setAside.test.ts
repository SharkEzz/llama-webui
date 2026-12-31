import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { Array as Arr, Effect, FileSystem, Order, Path } from 'effect';
import { asideOf, restoreSetAside } from './setAside.ts';

layer(NodeServices.layer)('restoreSetAside', (it) => {
  it.effect('gives back their names to the files a deletion cut short had set aside', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-aside-' });
      const at = (file: string) => paths.join(root, file);
      const write = (file: string, text: string) => fs.writeFileString(file, text);
      yield* fs.makeDirectory(at('org/repo'), { recursive: true });
      yield* write(asideOf(paths, at('org/repo/a.gguf')), 'a');
      // Downloaded again since: the one to delete goes.
      yield* write(asideOf(paths, at('b.gguf')), 'old');
      yield* write(at('b.gguf'), 'new');
      yield* write(at('.hidden.gguf'), 'c');
      yield* restoreSetAside(root);
      const left = yield* fs.readDirectory(root, { recursive: true });
      assert.deepStrictEqual(Arr.sort(left, Order.String), [
        '.hidden.gguf',
        'b.gguf',
        'org',
        'org/repo',
        'org/repo/a.gguf',
      ]);
      const [a, b] = [yield* fs.readFileString(at('org/repo/a.gguf')), yield* fs.readFileString(at('b.gguf'))];
      assert.deepStrictEqual([a, b], ['a', 'new']);
      // No folder: nothing to do.
      yield* restoreSetAside(at('missing'));
    }),
  );
});
