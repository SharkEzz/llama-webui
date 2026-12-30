import { RESERVED_VARIABLES, VariableReserved } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Record } from 'effect';

/** Variables a launch lays over the environment, and whose they are, as the message says it. */
interface Variables {
  readonly of: 'the profile' | 'Settings' | 'the benchmark';
  readonly env: Readonly<Record<string, string>>;
}

/** The field of the profile to use instead of the variable `name`, when the variable takes effect. */
const fieldOf = (name: string): Option.Option<string> =>
  Record.get(RESERVED_VARIABLES, name).pipe(Option.flatMapNullishOr(({ field }) => field));

const messageOf = (of: Variables['of'], names: Arr.NonEmptyReadonlyArray<string>): string => {
  const fields = Arr.dedupe(Arr.flatMap(names, (name) => Option.toArray(fieldOf(name))));
  const them = names.length > 1 ? 'them' : 'it';
  return `The variables of ${of} set ${Arr.join(names, ', ')}, which llama-webui manages: remove ${them} and use the profile fields (${Arr.join(fields, ', ')}) instead`;
};

/**
 * Refuses a launch when the variables of its profile or of the settings would add a projector, a draft model or a
 * speculative type the profile does not show: stored before they were refused. The variable of a flag llama-webui always
 * passes (`LLAMA_ARG_PORT`…) has no effect, so it refuses no launch: one in the settings would block every profile.
 */
export const checkVariables = Effect.fn('supervisor.checkVariables')(function* (all: ReadonlyArray<Variables>) {
  for (const { of, env } of all) {
    const names = Arr.filter(Record.keys(env), (name) => Option.isSome(fieldOf(name)));
    if (Arr.isReadonlyArrayNonEmpty(names))
      return yield* VariableReserved.make({ message: messageOf(of, names), variables: names });
  }
});
