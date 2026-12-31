import { Array as Arr, Option } from 'effect';

const SETPRIV = 'setpriv';
/** What ends the options of `setpriv`. */
const END_OF_OPTIONS = '--';

/** `argv` run by `setpriv --pdeathsig KILL --`: the kernel kills the program when llama-webui dies, however it does. */
export const dyingWithUs = (argv: ReadonlyArray<string>): ReadonlyArray<string> => [
  SETPRIV,
  '--pdeathsig',
  'KILL',
  END_OF_OPTIONS,
  ...argv,
];

/** The program's own command, from the one that runs it, behind `setpriv` or not. */
export const withoutSetpriv = (argv: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (argv[0] !== SETPRIV) return argv;
  return Option.match(
    Arr.findFirstIndex(argv, (arg) => arg === END_OF_OPTIONS),
    { onNone: () => argv, onSome: (i) => Arr.drop(argv, i + 1) },
  );
};
