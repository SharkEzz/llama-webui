import { NodeServices } from '@effect/platform-node';
import { assert, layer } from '@effect/vitest';
import { deviceFlags, parseHelp } from '@llama-webui/shared';
import { Array as Arr, Effect, FileSystem, Option, Order, Path, String as Str } from 'effect';
import { PLACEMENT_VARIABLES } from '../memory/serverArgs.ts';
import { VERBOSITY_FLAGS } from '../supervisor/command.ts';
import { DEVICE_FLAGS, DEVICE_VARIABLES } from '../supervisor/devices.ts';

/** The whole `--help` of a llama-server (b13840). */
const readHelp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.join(import.meta.dirname, '../../../testdata/llama-server-help-full.txt'));
});
const sorted = (names: ReadonlyArray<string>) => Arr.sort(names, Order.String);

/*
 * To see what a newer build changes: `llama-server --help > testdata/llama-server-help-full.txt`, then these tests and
 * those of `packages/webui-shared/src/llama/listed.test.ts`.
 */
layer(NodeServices.layer)('the lists the server writes by hand, against --help (#264)', (it) => {
  it.effect('the flags and the variables that name devices', () =>
    Effect.gen(function* () {
      const help = yield* readHelp;
      const { names, variables } = deviceFlags(parseHelp(help));
      assert.deepStrictEqual(sorted(DEVICE_FLAGS), sorted(names));
      assert.deepStrictEqual(sorted(DEVICE_VARIABLES), sorted(variables));
    }),
  );

  it.effect('the flags that set the verbosity, under every name', () =>
    Effect.gen(function* () {
      const help = yield* readHelp;
      const { byName } = parseHelp(help);
      const names = Arr.flatMap(['-v', '-lv'], (flag) =>
        Option.match(Option.fromUndefinedOr(byName.get(flag)), { onNone: () => [], onSome: (found) => found.names }),
      );
      assert.deepStrictEqual(sorted(VERBOSITY_FLAGS), sorted(names));
    }),
  );

  it.effect('the variables that place a model', () =>
    Effect.gen(function* () {
      const help = yield* readHelp;
      const unknown = Arr.filter(PLACEMENT_VARIABLES, (name) => !Str.includes(`(env: ${name})`)(help));
      // llama.cpp reads the negated form without listing it.
      assert.deepStrictEqual(unknown, ['LLAMA_ARG_NO_KV_OFFLOAD']);
    }),
  );
});
