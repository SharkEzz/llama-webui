import { RESERVED_VARIABLES, reservedVariable, VariableReserved } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Record } from 'effect';

/** Variables a launch lays over the environment, and whose they are, as the message says it. */
interface Variables {
  readonly of: 'the profile' | 'Settings' | 'the benchmark';
  readonly env: Readonly<Record<string, string>>;
}

const messageOf = (of: Variables['of'], names: Arr.NonEmptyReadonlyArray<string>): string => {
  const fields = Arr.dedupe(
    Arr.flatMap(names, (name) =>
      Record.get(RESERVED_VARIABLES, name).pipe(
        Option.flatMapNullishOr(({ field }) => field),
        Option.toArray,
      ),
    ),
  );
  const them = names.length > 1 ? 'them' : 'it';
  const instead = Arr.isReadonlyArrayNonEmpty(fields)
    ? ` and use the profile fields (${Arr.join(fields, ', ')}) instead`
    : '';
  return `The variables of ${of} set ${Arr.join(names, ', ')}, which llama-webui manages: remove ${them}${instead}`;
};

/**
 * Refuses a launch when the variables of its profile or of the settings stand for a reserved flag: stored before they
 * were refused, they would add a model, a projector or a draft model the profile does not show.
 */
export const checkVariables = Effect.fn('supervisor.checkVariables')(function* (all: ReadonlyArray<Variables>) {
  for (const { of, env } of all) {
    const names = Arr.filter(Record.keys(env), (name) => reservedVariable(name) !== undefined);
    if (Arr.isReadonlyArrayNonEmpty(names))
      return yield* VariableReserved.make({ message: messageOf(of, names), variables: names });
  }
});
