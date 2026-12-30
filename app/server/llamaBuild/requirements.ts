import { GiB, type LlamaRequirements, type LlamaTool } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Order, String as Str } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { which } from '../bench/which.ts';
import { freeBytesOf } from '../downloads/freeSpace.ts';
import { boundedText } from '../process/bounded.ts';

/** The first CMake with `--fresh`, which a change of options needs. */
export const MIN_CMAKE = '3.24';
/** The clone with its files and the objects of a CUDA build take over 1 GiB: the rest is a margin. */
export const NEEDED_BYTES = 3 * GiB;

const VERSION_TIMEOUT = '5 seconds';
const MAX_VERSION = 64 * 1024;

/** A program to look for: the first of `names` in the `PATH`. */
interface Wanted {
  readonly id: string;
  readonly label: string;
  readonly names: ReadonlyArray<string>;
  readonly purpose: string;
  readonly min?: string;
}

const CXX = 'Compiles llama.cpp.';
const ALWAYS: ReadonlyArray<Wanted> = [
  { id: 'git', label: 'git', names: ['git'], purpose: 'Downloads llama.cpp and its new commits.' },
  {
    id: 'cmake',
    label: 'CMake',
    names: ['cmake'],
    purpose: `Configures the build. Version ${MIN_CMAKE} or later.`,
    min: MIN_CMAKE,
  },
  { id: 'cc', label: 'C compiler', names: ['cc', 'gcc', 'clang'], purpose: CXX },
  { id: 'cxx', label: 'C++ compiler', names: ['c++', 'g++', 'clang++'], purpose: CXX },
];
const NINJA: Wanted = { id: 'ninja', label: 'Ninja', names: ['ninja'], purpose: 'Runs the build, faster than make.' };
const MAKE: Wanted = { id: 'make', label: 'make', names: ['make'], purpose: 'Runs the build when Ninja is missing.' };
const OPTIONAL: ReadonlyArray<Wanted> = [
  { id: 'ccache', label: 'ccache', names: ['ccache'], purpose: 'Makes the next builds faster.' },
  { id: 'nvcc', label: 'CUDA compiler (nvcc)', names: ['nvcc'], purpose: 'Only for a CUDA build (NVIDIA GPUs).' },
];

const numbers = (version: string) => Arr.map(Str.split(version, '.'), Number);

/** Whether `version` is `min` or later, number by number (`3.9` is before `3.24`). */
export const atLeast =
  (min: string) =>
  (version: string): boolean =>
    Order.isGreaterThanOrEqualTo(Arr.makeOrder(Order.Number))(numbers(version), numbers(min));

/** The version in what `<program> --version` printed: its first dotted number. */
export const versionIn = (output: string): string | null => /\d+(?:\.\d+)+/.exec(output)?.[0] ?? null;

/** The version of the program at `file`; null when it does not tell it. */
const versionOf = Effect.fnUntraced(
  function* (file: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(file, ['--version'], { stdin: 'ignore', stderr: 'ignore', forceKillAfter: '1 second' }),
    );
    const output = yield* boundedText(handle.stdout, MAX_VERSION);
    return versionIn(output);
  },
  Effect.scoped,
  Effect.timeout(VERSION_TIMEOUT),
  Effect.orElseSucceed(() => null),
);

/** `wanted` as this machine has it. */
const look = Effect.fnUntraced(function* (wanted: Wanted, required: boolean) {
  const { id, label, purpose, names, min } = wanted;
  const found = yield* Effect.findFirst(names, (name) => Effect.map(which(name), Option.isSome)).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.succeedNone, onSome: which })),
  );
  if (Option.isNone(found)) {
    return { id, label, purpose, required, status: 'missing', path: null, version: null } satisfies LlamaTool;
  }
  const version = yield* versionOf(found.value);
  // A version that cannot be read is not held against the program: the build itself tells.
  const old = min !== undefined && version !== null && !atLeast(min)(version);
  const tool: LlamaTool = {
    id,
    label,
    purpose,
    required,
    status: old ? 'outdated' : 'ok',
    path: found.value,
    version,
  };
  return tool;
});

/** The programs a build uses and the free space of the disk of `dir`, the folder builds are made in. */
export const readRequirements = Effect.fn('llamaBuild.readRequirements')(function* (dir: string) {
  const [always, ninja, make, optional, freeBytes] = yield* Effect.all(
    [
      Effect.forEach(ALWAYS, (wanted) => look(wanted, true), { concurrency: 'unbounded' }),
      look(NINJA, false),
      look(MAKE, true),
      Effect.forEach(OPTIONAL, (wanted) => look(wanted, false), { concurrency: 'unbounded' }),
      freeBytesOf(dir),
    ],
    { concurrency: 'unbounded' },
  );
  // Either of them runs the build.
  const runners = [ninja, { ...make, required: ninja.status !== 'ok' }];
  const tools = [...always, ...runners, ...optional];
  const reply: LlamaRequirements = {
    tools,
    freeBytes,
    neededBytes: NEEDED_BYTES,
    ready:
      Arr.every(tools, (tool) => !tool.required || tool.status === 'ok') &&
      (freeBytes === null || freeBytes >= NEEDED_BYTES),
  };
  return reply;
});
