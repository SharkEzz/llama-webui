import { type QualityServer, QualityServerUnsupported, ServerNotReady } from '@llama-webui/shared';
import { Effect, Equal, Option, type Path, Predicate, Record as Rec } from 'effect';
import { dual } from 'effect/Function';
import { probeUrl } from 'llamacpp-js/client';
import { type ChatTarget, chatTarget } from '../chat/target.ts';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { props } from '../llama/probes.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';

/** The keys of `/props` a run records: what says which model, which build and how it samples. */
const PROPS_KEYS = ['model_path', 'build_info', 'total_slots', 'default_generation_settings'] as const;

const notReady = () => ServerNotReady.make({ message: 'llama-server is not ready' });

/**
 * The llama-server at `target` as a run records it: its profile and command line (the supervisor's last command when it
 * is the target's profile), its model and the keys of `/props` that describe it. `/props` that does not answer is
 * `ServerNotReady`; a server in router mode (`role: router`) is refused.
 */
export const snapshotAt = Effect.fn('quality.snapshotAt')(function* (
  target: ChatTarget,
): Effect.fn.Return<QualityServer, ServerNotReady | QualityServerUnsupported, Supervisor | ProfilesRepo | LlamaHttp> {
  const supervisor = yield* Supervisor;
  const profiles = yield* ProfilesRepo;
  const read = yield* props(probeUrl(target.host, target.port)).pipe(
    Effect.updateService(LlamaHttp, keyed(target.apiKey)),
    Effect.mapError(notReady),
  );
  if (Rec.get(read, 'role').pipe(Option.exists((role) => role === 'router'))) {
    return yield* QualityServerUnsupported.make({
      message: 'An external llama-server in router mode is not supported: load one model',
    });
  }
  const { profileId } = target;
  const lastCommand = yield* supervisor.lastCommand;
  const last = Option.filter(lastCommand, (command) => command.profileId === profileId);
  const profileName = Option.isSome(last)
    ? Option.some(last.value.profileName)
    : profileId === null
      ? Option.none<string>()
      : yield* profiles.get(profileId).pipe(
          Effect.map((profile) => Option.some(profile.name)),
          Effect.orElseSucceed(() => Option.none<string>()),
        );
  const recorded: Record<string, unknown> = {};
  for (const key of PROPS_KEYS) {
    const value = read[key];
    if (value !== undefined) recorded[key] = value;
  }
  return {
    profileId,
    profileName: Option.getOrNull(profileName),
    command: Option.match(last, { onNone: () => null, onSome: (command) => command.display }),
    modelPath: target.modelPath ?? (Predicate.isString(read.model_path) ? read.model_path : null),
    props: recorded,
  };
});

/** The llama-server that answers the chat (`chatTarget`), as a run records it; none is `ServerNotReady`. */
export const snapshotOf: Effect.Effect<
  QualityServer,
  ServerNotReady | QualityServerUnsupported,
  Supervisor | ProfilesRepo | Path.Path | LlamaHttp
> = chatTarget.pipe(
  Effect.flatMap(Option.match({ onNone: () => Effect.fail(notReady()), onSome: snapshotAt })),
  Effect.withSpan('quality.snapshotOf'),
);

/** A value of the recorded `/props`, at `key` then `sub` when given. */
const propAt = (server: QualityServer, key: string, sub?: string): unknown => {
  const value = Option.getOrUndefined(Rec.get(server.props, key));
  if (sub === undefined) return value;
  return Predicate.hasProperty(value, sub) ? value[sub] : undefined;
};

/**
 * Whether `b` is the configuration `a` measured: a managed server runs the same profile with the same command line; an
 * external one (no profile and no command line on either side) the same model, build, slot context and default sampling
 * of `/props`. A managed run whose profile was deleted since (its `profileId` gone to null, its command kept) is not
 * the configuration of an external server.
 */
export const sameConfig: {
  (b: QualityServer): (a: QualityServer) => boolean;
  (a: QualityServer, b: QualityServer): boolean;
} = dual(2, (a: QualityServer, b: QualityServer): boolean => {
  if (a.profileId !== b.profileId) return false;
  if (a.profileId !== null) return a.command === b.command;
  if (a.command !== null || b.command !== null) return false;
  return (
    Equal.equals(propAt(a, 'model_path'), propAt(b, 'model_path')) &&
    Equal.equals(propAt(a, 'build_info'), propAt(b, 'build_info')) &&
    Equal.equals(
      propAt(a, 'default_generation_settings', 'n_ctx'),
      propAt(b, 'default_generation_settings', 'n_ctx'),
    ) &&
    Equal.equals(propAt(a, 'default_generation_settings', 'params'), propAt(b, 'default_generation_settings', 'params'))
  );
});
