import { assert, describe, it, layer } from '@effect/vitest';
import { Array as Arr, Effect, FileSystem } from 'effect';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { Flags } from '../flags/Flags.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { FAKE } from '../testing/llama.ts';
import { ServicesTest } from '../testing/services.ts';
import { parseBuild, readSoftware } from './software.ts';

describe('parseBuild', () => {
  it('reads a build and its commit, or neither (#176)', () => {
    assert.deepStrictEqual(parseBuild('b12119 (6f1e65437)'), { build: 12119, commit: '6f1e65437' });
    assert.deepStrictEqual(parseBuild(null), { build: null, commit: null });
    assert.deepStrictEqual(parseBuild('unknown'), { build: null, commit: null });
  });
});

layer(ServicesTest, { excludeTestServices: true })('readSoftware', (it) => {
  it.effect('is the build and every flag name of the binary setting (#176)', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      yield* settings.patch({ binary: FAKE });
      const software = yield* readSoftware;
      const hardware = yield* BenchHardware;
      const catalog = yield* Flags.use((flags) => flags.catalog);
      const build = yield* hardware.build(FAKE);
      assert.deepStrictEqual(software, {
        ...parseBuild(build),
        flags: Arr.flatMap(catalog.flags, (f) => f.names),
      });
      assert.isNotNull(software.build);
      assert.isAbove(software.flags.length, 0);
    }),
  );

  it.effect('a binary that does not exist has no build and no flag, and does not fail (#176)', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-software-' });
      const settings = yield* SettingsRepo;
      yield* settings.patch({ binary: `${dir}/llama-server` });
      const software = yield* readSoftware;
      assert.deepStrictEqual(software, { build: null, commit: null, flags: [] });
    }).pipe(Effect.scoped),
  );
});
