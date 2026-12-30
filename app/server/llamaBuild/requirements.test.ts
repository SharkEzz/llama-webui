import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { Array as Arr, ConfigProvider, Effect, FileSystem, Record as Rec } from 'effect';
import { atLeast, readRequirements, versionIn } from './requirements.ts';

/** The requirements of a machine whose whole `PATH` holds `programs`, each printing its `--version`. */
const requirementsWith = Effect.fnUntraced(function* (programs: Readonly<Record<string, string>>) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-requirements-' });
  for (const [name, version] of Rec.toEntries(programs)) {
    yield* fs.writeFileString(`${dir}/${name}`, `#!/bin/sh\necho "${version}"\n`);
    yield* fs.chmod(`${dir}/${name}`, 0o755);
  }
  const { ready, tools } = yield* readRequirements(`${dir}/llama.cpp`).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ PATH: dir })),
  );
  return { ready, tools: Arr.map(tools, (t) => [t.id, t.status, t.required, t.version] as const) };
});

const GOOD = { git: 'git version 2.50.1', cmake: 'cmake version 4.0.2', cc: 'cc (GCC) 16.2.1 20261010' };

layer(NodeServices.layer, { excludeTestServices: true })('readRequirements', (it) => {
  it.effect('tells what is missing or too old in the PATH (#253)', () =>
    Effect.gen(function* () {
      const lacking = yield* requirementsWith({ ...GOOD, cmake: 'cmake version 3.9.0', 'g++': 'g++ (GCC) 14.1.0' });
      assert.deepStrictEqual(lacking, {
        ready: false,
        tools: [
          ['git', 'ok', true, '2.50.1'],
          ['cmake', 'outdated', true, '3.9.0'],
          ['cc', 'ok', true, '16.2.1'],
          ['cxx', 'ok', true, '14.1.0'],
          ['ninja', 'missing', false, null],
          ['make', 'missing', true, null],
          ['ccache', 'missing', false, null],
          ['nvcc', 'missing', false, null],
        ],
      });
    }),
  );

  it.effect('either Ninja or make runs the build (#253)', () =>
    Effect.gen(function* () {
      const needsMake = Effect.fnUntraced(function* (programs: Readonly<Record<string, string>>) {
        const { tools } = yield* requirementsWith({ ...GOOD, 'c++': 'c++ 16.2.1', ...programs });
        return Arr.some(tools, ([, status, required]) => required && status !== 'ok');
      });
      const lacks = yield* Effect.forEach([{}, { ninja: '1.13.2' }, { make: 'GNU Make 4.4.1' }], needsMake);
      assert.deepStrictEqual(lacks, [true, false, false]);
    }),
  );

  it.effect('a version is compared number by number, one that cannot be read is accepted (#253)', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(Arr.map(['3.9.0', '3.24', '3.24.1', '4.0'], atLeast('3.24')), [false, true, true, true]);
      assert.strictEqual(versionIn('Cuda compilation tools, release 13.5, V13.5.20'), '13.5');
      const { tools } = yield* requirementsWith({ ...GOOD, cmake: 'cmake' });
      assert.deepStrictEqual(tools[1], ['cmake', 'ok', true, null]);
    }),
  );
});
