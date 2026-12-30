import { assert, describe, it } from '@effect/vitest';
import type { CmakeOption } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, String as Str } from 'effect';
import { buildId, outdated } from './builds.ts';
import {
  configureArgs,
  failureOf,
  importedValues,
  noFailure,
  optionsOf,
  parseCache,
  progressOf,
  readFailure,
} from './cmake.ts';

const entry = (name: string, type: string, value: string, properties: Readonly<Record<string, string>> = {}) => ({
  name,
  type,
  value,
  properties: Arr.map(Rec.toEntries(properties), ([key, text]) => ({ name: key, value: text })),
});

const option = (name: string, type: CmakeOption['type'], value: string): CmakeOption => ({
  name,
  type,
  value,
  help: '',
  choices: [],
  advanced: false,
});

describe('the options of a build', () => {
  it("llama.cpp's own come first, what a person cannot set is left out (#253)", () => {
    const options = optionsOf([
      entry('CMAKE_BUILD_TYPE', 'STRING', 'Release', { STRINGS: 'Debug;Release', HELPSTRING: 'Build type' }),
      entry('LLAMA_OPENSSL', 'BOOL', 'ON'),
      entry('GGML_RARE', 'BOOL', 'ON', { ADVANCED: '1' }),
      entry('GGML_CCACHE_FOUND', 'FILEPATH', '/usr/bin/ccache'),
      entry('GGML_CUDA', 'BOOL', 'OFF', { HELPSTRING: 'ggml: use CUDA' }),
      entry('CMAKE_CACHE_MAJOR_VERSION', 'INTERNAL', '4'),
      entry('ggml_SOURCE_DIR', 'STATIC', '/src'),
    ]);
    assert.deepStrictEqual(
      Arr.map(options, ({ name, advanced }) => [name, advanced]),
      [
        ['GGML_CUDA', false],
        ['LLAMA_OPENSSL', false],
        ['CMAKE_BUILD_TYPE', true],
        ['GGML_CCACHE_FOUND', true],
        ['GGML_RARE', true],
      ],
    );
    assert.deepInclude(options[0], { type: 'BOOL', value: 'OFF', help: 'ggml: use CUDA', choices: [] });
    assert.deepStrictEqual(options[2]?.choices, ['Debug', 'Release']);
  });

  it('those of another build folder: what was given by hand and what differs, not the paths CMake found (#253)', () => {
    const cache = parseCache(
      Arr.join(
        [
          '# This is the CMakeCache file.',
          '//ggml: use CUDA',
          'GGML_CUDA:BOOL=ON',
          'GGML_NATIVE:BOOL=1',
          'GGML_CUDA_FA_QUANTS:STRING=q8_0-q8_0;f16-f16',
          'GGML_CCACHE_FOUND:FILEPATH=/opt/ccache',
          'CMAKE_C_COMPILER:FILEPATH=/usr/bin/clang',
          'CMAKE_CUDA_ARCHITECTURES:UNINITIALIZED=120a-real;86',
          'CMAKE_BUILD_RPATH_USE_ORIGIN:UNINITIALIZED=ON',
          'LLAMA_CURL:BOOL=ON',
          'CMAKE_GENERATOR:INTERNAL=Unix Makefiles',
          '',
        ],
        '\n',
      ),
    );
    const options = [
      option('GGML_CUDA', 'BOOL', 'OFF'),
      option('GGML_NATIVE', 'BOOL', 'ON'),
      option('GGML_CUDA_FA_QUANTS', 'STRING', 'q8_0-q8_0;f16-f16'),
      option('GGML_CCACHE_FOUND', 'FILEPATH', '/usr/bin/ccache'),
      option('CMAKE_C_COMPILER', 'FILEPATH', '/usr/bin/cc'),
    ];
    assert.deepStrictEqual(importedValues({ cache, options }), {
      GGML_CUDA: 'ON',
      CMAKE_C_COMPILER: '/usr/bin/clang',
      CMAKE_CUDA_ARCHITECTURES: '120a-real;86',
    });
  });

  it('each is one argument, and ours comes last (#253)', () => {
    const values = { CMAKE_CXX_FLAGS: '-O3 -g; $(touch x)', CMAKE_BUILD_RPATH_USE_ORIGIN: 'OFF' };
    const args = configureArgs({ source: '/s', dir: '/b', ninja: false, values });
    assert.deepStrictEqual(args, [
      '--fresh',
      '-S',
      '/s',
      '-B',
      '/b',
      '-G',
      'Unix Makefiles',
      '-DCMAKE_CXX_FLAGS=-O3 -g; $(touch x)',
      '-DCMAKE_BUILD_RPATH_USE_ORIGIN=OFF',
      '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON',
    ]);
  });
});

describe('the output of a build', () => {
  it('tells the progress of Ninja and of make (#253)', () => {
    const lines = ['[12/345] Building CXX object a.o', '[  7%] Building C object b.o', '[100%] Built target ggml', 'x'];
    assert.deepStrictEqual(Arr.map(lines, progressOf), [
      Option.some({ done: 12, total: 345 }),
      Option.some({ done: 7, total: 100 }),
      Option.some({ done: 100, total: 100 }),
      Option.none(),
    ]);
  });

  it('tells why it failed: what CMake says of its error, else the first error of a compiler (#253)', () => {
    const cases = [
      '-- Found Git\nCMake Error at CMakeLists.txt:12 (message):\n  No such backend\n  here\n\nCall Stack:\n  x',
      '[3/9] Building a.o\nFAILED: a.o\na.cpp:1:2: error: no member named x\nb.cpp:1:2: error: other',
      '[9/9] Linking\n/usr/bin/ld: cannot find -lcurl: No such file\ncollect2: error: ld returned 1 exit status',
      'a.cpp:1:2: warning: no error here\nKilled',
    ];
    assert.deepStrictEqual(
      Arr.map(cases, (text) => Option.getOrNull(failureOf(readFailure(Str.split(text, '\n'))(noFailure)))),
      [
        'No such backend here',
        'a.cpp:1:2: error: no member named x',
        '/usr/bin/ld: cannot find -lcurl: No such file',
        null,
      ],
    );
  });

  it('is read batch by batch, and only what tells the failure is kept', () => {
    const noise = Arr.makeBy(1000, (i) => `a.cpp:${i}:1: warning: unused`);
    const batches = [
      noise,
      ['x.c:1:1: error: a probe failed'],
      ['CMake Error at CMakeLists.txt:12 (message):'],
      ['  No such backend'],
      ['  here', '', '-- Configuring incomplete, errors occurred!'],
      noise,
    ];
    const seen = Arr.reduce(batches, noFailure, (kept, lines) => readFailure(lines)(kept));
    assert.strictEqual(Option.getOrNull(failureOf(seen)), 'No such backend here');
    assert.strictEqual(seen.cmake.length, 20);
    assert.deepStrictEqual(seen.other, Option.some('x.c:1:1: error: a probe failed'));
  });
});

describe('the builds kept', () => {
  const version = { id: 'a', number: 1, tag: null, title: '', at: 0 };
  const build = (id: string, error: string | null = null) => ({
    id,
    version,
    values: {},
    at: 0,
    durationMs: 0,
    sizeBytes: 0,
    error,
  });

  it('the last three that run, the newest whatever it is, and the one in use (#253)', () => {
    const builds = [
      build('g', 'broken'),
      build('f'),
      build('e', 'broken'),
      build('d'),
      build('c'),
      build('b'),
      build('a'),
    ];
    assert.deepStrictEqual(outdated((id) => id === 'a')(builds), ['e', 'b']);
    assert.deepStrictEqual(outdated(() => false)([]), []);
  });

  it('an id is the number of the commit and the time in UTC (#253)', () => {
    assert.strictEqual(buildId({ number: 13811, at: Date.UTC(2026, 11, 30, 7, 4, 5) }), 'b13811-20261230-070405');
  });
});
