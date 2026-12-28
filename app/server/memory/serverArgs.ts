import { Array as Arr, Option, String as Str } from 'effect';

/** What ends the options of `setpriv` in the command of a managed server. */
const END_OF_OPTIONS = '--';
const MODEL_FLAGS = ['-m', '--model'];

/** The binary and the arguments of a llama-server, from the command that runs it (behind `setpriv` or not). */
export const serverCommand = (
  argv: ReadonlyArray<string>,
): { readonly binary: string; readonly args: ReadonlyArray<string> } => {
  const own =
    argv[0] === 'setpriv'
      ? Option.match(
          Arr.findFirstIndex(argv, (arg) => arg === END_OF_OPTIONS),
          {
            onNone: () => argv,
            onSome: (i) => Arr.drop(argv, i + 1),
          },
        )
      : argv;
  return { binary: own[0] ?? '', args: Arr.drop(own, 1) };
};

/** The model file `args` name (`-m`, `--model`, `=` form), the last one as llama-server takes it. */
export const modelOfArgs = (args: ReadonlyArray<string>): Option.Option<string> =>
  Arr.last(
    Arr.flatMap(args, (arg, i) => {
      if (Arr.contains(MODEL_FLAGS, arg)) return Option.toArray(Arr.get(args, i + 1));
      return Str.startsWith('--model=')(arg) ? [Str.slice('--model='.length)(arg)] : [];
    }),
  );
