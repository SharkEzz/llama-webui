import { assert, describe, it } from '@effect/vitest';
import type { HfFile } from '@llama-webui/shared';
import { Array as Arr, Option } from 'effect';
import { compareModel, type FileOnDisk, originOf, type TrackedFile } from './compare.ts';
import type { ModelSource } from './ModelSourcesRepo.ts';

const file = (repoPath: string, size: number, sha256: string | null): TrackedFile => ({
  path: `/m/o/r/${repoPath}`,
  repoPath,
  size,
  sha256,
  mtime: 5,
});
const hub = (path: string, size: number, sha256: string | null): HfFile => ({ path, size, sha256 });

describe('compareModel', () => {
  const cases: ReadonlyArray<
    readonly [name: string, files: ReadonlyArray<TrackedFile>, on: ReadonlyArray<HfFile>, status: string, get: string[]]
  > = [
    ['the same content', [file('a', 1, 'x')], [hub('a', 1, 'x')], 'current', []],
    ['another content of the same size', [file('a', 1, 'x')], [hub('a', 1, 'y')], 'outdated', ['a']],
    ['an unknown content of another size', [file('a', 1, null)], [hub('a', 2, 'y')], 'outdated', ['a']],
    ['an unknown content of the same size', [file('a', 1, null)], [hub('a', 1, 'y')], 'unverified', []],
    ['the same size where the Hub has no sha256', [file('a', 1, null)], [hub('a', 1, null)], 'current', []],
    ['a file only moved', [file('a', 1, 'x')], [hub('b/a', 1, 'x')], 'current', []],
    ['a file removed', [file('a', 1, 'x')], [hub('b', 1, 'y')], 'removed', []],
    [
      'two files whose names were swapped',
      [file('a', 1, 'x')],
      [hub('a', 1, 'y'), hub('b', 1, 'x')],
      'outdated',
      ['a'],
    ],
    [
      'one shard changed: the other one is kept',
      [file('1', 1, 'x'), file('2', 1, 'y')],
      [hub('1', 1, 'x'), hub('2', 1, 'z')],
      'outdated',
      ['2'],
    ],
    [
      'one shard changed, the other never verified: both',
      [file('1', 1, null), file('2', 1, 'y')],
      [hub('1', 1, 'x'), hub('2', 1, 'z')],
      'outdated',
      ['1', '2'],
    ],
    ['a shard gone wins over one changed', [file('1', 1, 'x'), file('2', 1, 'y')], [hub('2', 1, 'z')], 'removed', []],
  ];
  for (const [name, files, on, status, get] of cases) {
    it(`${name}: ${status}`, () => {
      const compared = compareModel({ files, hub: on });
      assert.deepStrictEqual([compared.status, Arr.map(compared.files, (f) => f.path)], [status, get]);
    });
  }
});

describe('originOf', () => {
  const disk = (path: string, size = 10, mtime = 5): FileOnDisk => ({ path, size, mtime });
  const source = (path: string, more: Partial<ModelSource> = {}): ModelSource => ({
    path,
    repo: 'o/r',
    revision: 'rev',
    repoPath: 'Q/m.gguf',
    size: 10,
    sha256: 'x',
    mtime: 5,
    downloadedAt: 100,
    ...more,
  });
  const origin = (relPath: string, files: Arr.NonEmptyReadonlyArray<FileOnDisk>, sources: ReadonlyArray<ModelSource>) =>
    originOf({ root: '/m', entry: { relPath }, files, sources: new Map(Arr.map(sources, (s) => [s.path, s])) });

  it('the recorded repository, whatever the folder is called', () => {
    const path = '/m/mine/Q/m.gguf';
    const found = Option.getOrThrow(origin('mine/Q/m.gguf', [disk(path)], [source(path)]));
    assert.deepStrictEqual(found, {
      repo: 'o/r',
      dir: '/m/mine',
      recorded: true,
      revision: 'rev',
      since: 100,
      files: [{ path, size: 10, mtime: 5, repoPath: 'Q/m.gguf', sha256: 'x' }],
    });
  });

  it('a file written since it was recorded falls back on its folder, its content unknown', () => {
    const path = '/m/o/r/Q/m.gguf';
    for (const now of [disk(path, 11), disk(path, 10, 6)]) {
      const found = Option.getOrThrow(origin('o/r/Q/m.gguf', [now], [source(path)]));
      assert.deepStrictEqual(
        [found.repo, found.recorded, found.revision, found.since, found.files[0].sha256],
        ['o/r', false, null, now.mtime, null],
      );
    }
  });

  it('a row of the migration, without a modification time, is told by the size alone', () => {
    const path = '/m/o/r/Q/m.gguf';
    const found = Option.getOrThrow(origin('o/r/Q/m.gguf', [disk(path, 10, 77)], [source(path, { mtime: null })]));
    assert.strictEqual(found.files[0].sha256, 'x');
  });

  it('no repository for a model at the root, in one folder, or in folders no repository could be named after', () => {
    for (const rel of ['m.gguf', 'one/m.gguf', 'my models/r/m.gguf']) {
      assert.deepStrictEqual(origin(rel, [disk(`/m/${rel}`)], []), Option.none());
    }
  });

  it('the commit is the last download’s; none when a file is of no known commit', () => {
    const [a, b] = ['/m/o/r/m-1.gguf', '/m/o/r/m-2.gguf'];
    const one = source(a, { repoPath: 'm-1.gguf', revision: 'old' });
    const two = source(b, { repoPath: 'm-2.gguf', revision: 'new', downloadedAt: 200 });
    const files = [disk(a), disk(b)] as const;
    const found = Option.getOrThrow(origin('o/r/m-1.gguf', files, [one, two]));
    assert.deepStrictEqual([found.revision, found.since], ['new', 200]);
    const partly = Option.getOrThrow(origin('o/r/m-1.gguf', files, [one, { ...two, revision: null }]));
    assert.isNull(partly.revision);
  });
});
