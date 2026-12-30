import { ExternalServerRunning, type QualityServer, ServerNotReady } from '@llama-webui/shared';
import { Effect, Option, type Path, Predicate } from 'effect';
import { dual } from 'effect/Function';
import { type ChatTarget, chatTarget } from '../chat/target.ts';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { baseUrlOf, props } from '../llama/probes.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';

/** The keys of `/props` a run records: what says which model, which build and how it samples. */
const PROPS_KEYS = ['model_path', 'build_info', 'total_slots', 'default_generation_settings'] as const;

const notReady = () => ServerNotReady.make({ message: 'llama-server is not ready' });

/**
 * The llama-server at `target` as a run records it: its profile and command line (the supervisor's last command when it
 * is the target's profile), its model and the keys of `/props` that describe it. `/props` that does not answer is
 * `ServerNotReady`.
 */
export const snapshotAt = Effect.fn('quality.snapshotAt')(function* (
  target: ChatTarget,
): Effect.fn.Return<QualityServer, ServerNotReady, Supervisor | ProfilesRepo | LlamaHttp> {
  const supervisor = yield* Supervisor;
  const profiles = yield* ProfilesRepo;
  const read = yield* props(baseUrlOf(target)).pipe(
    Effect.updateService(LlamaHttp, keyed(target.apiKey)),
    Effect.mapError(notReady),
  );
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

/** Refuses an external llama-server: a run is asked of a server llama-webui launched, whose configuration it knows. */
export const refuseExternal: Effect.Effect<void, ExternalServerRunning, Supervisor> = Effect.gen(function* () {
  const supervisor = yield* Supervisor;
  const state = yield* supervisor.state;
  if (state.kind === 'external') {
    return yield* ExternalServerRunning.make({
      message: `An external llama-server is running on port ${state.port}: stop it first`,
    });
  }
});

/** The managed llama-server that answers the chat (`chatTarget`), as a run records it; none is `ServerNotReady`. */
export const snapshotOf: Effect.Effect<
  QualityServer,
  ServerNotReady | ExternalServerRunning,
  Supervisor | ProfilesRepo | Path.Path | LlamaHttp
> = refuseExternal.pipe(
  Effect.andThen(chatTarget),
  Effect.flatMap(Option.match({ onNone: () => Effect.fail(notReady()), onSome: snapshotAt })),
  Effect.withSpan('quality.snapshotOf'),
);

/**
 * Whether `b` is the configuration `a` measured: the same profile, launched with the same command line. A run without a
 * profile (it was deleted since, or the run was asked of an external server when that was possible) has no such server.
 */
export const sameConfig: {
  (b: QualityServer): (a: QualityServer) => boolean;
  (a: QualityServer, b: QualityServer): boolean;
} = dual(
  2,
  (a: QualityServer, b: QualityServer): boolean =>
    a.profileId !== null && a.profileId === b.profileId && a.command === b.command,
);
