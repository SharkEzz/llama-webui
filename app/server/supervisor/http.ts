import {
  Api,
  BenchRunning,
  NoProfileToRestart,
  QualityRunning,
  ServerNotReady,
  servesRequests,
} from '@llama-webui/shared';
import { Effect, type Path } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import type { BenchHardware } from '../bench/BenchHardware.ts';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { AppInfo } from '../config/AppInfo.ts';
import type { Flags } from '../flags/Flags.ts';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { baseUrlOf, props, targetOf } from '../llama/probes.ts';
import { LogRing } from '../logs/LogRing.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { type BuiltCommand, buildCommand } from './command.ts';
import { checkDevices } from './devices.ts';
import { Supervisor } from './Supervisor.ts';
import { checkVariables } from './variables.ts';

/** The endpoints of `/api/server` and the snapshot of `/api/state`, on the supervisor. */
export const ServerHandlers = HttpApiBuilder.group(
  Api,
  'server',
  Effect.fn(function* (handlers) {
    const supervisor = yield* Supervisor;
    const runner = yield* BenchRunner;
    const lock = yield* ServerLock;
    const profiles = yield* ProfilesRepo;
    const settings = yield* SettingsRepo;
    const ring = yield* LogRing;
    const { bootId } = yield* AppInfo;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Path.Path | LlamaHttp | BenchHardware | Flags>();

    /** The command of the profile `id` as it is stored now, on the settings as they are now; refused by its variables. */
    const commandFor = Effect.fn('ServerHandlers.commandFor')(function* (id: number) {
      const profile = yield* profiles.get(id);
      const current = yield* settings.get;
      yield* checkVariables([
        { of: 'the profile', env: profile.env },
        { of: 'Settings', env: current.env },
      ]);
      return yield* buildCommand({ profile, settings: current }).pipe(Effect.provideContext(services));
    });

    /** Refused while a benchmark (a request, a run, a sweep or the gate) or a quality run holds llama-server. */
    const notBenchmarking = Effect.gen(function* () {
      if (yield* runner.busy) return yield* BenchRunning.make({ message: 'A benchmark is running' });
      if (yield* lock.qualityRunning) return yield* QualityRunning.make({ message: 'A quality benchmark is running' });
    });

    /**
     * Looked at before anything is stopped, so that a server that runs is kept when the profile cannot start. The
     * listing takes time, during which a benchmark can begin: it is refused again after it.
     */
    const devicesFound = (cmd: BuiltCommand) =>
      checkDevices(cmd).pipe(Effect.provideContext(services), Effect.andThen(notBenchmarking));

    /** The profile just launched becomes the default one (after a launch that ended `crashed` too). */
    const remember = Effect.fn('ServerHandlers.remember')(function* (cmd: BuiltCommand) {
      const current = yield* settings.get;
      if (current.defaultProfileId !== cmd.profileId) {
        yield* settings.patch({ defaultProfileId: cmd.profileId }).pipe(Effect.orDie);
      }
    });

    const start = Effect.fn('ServerHandlers.start')(function* (id: number) {
      const cmd = yield* commandFor(id);
      yield* notBenchmarking;
      yield* devicesFound(cmd);
      yield* supervisor.start(cmd);
      yield* remember(cmd);
      return yield* supervisor.view;
    });

    const switchTo = Effect.fn('ServerHandlers.switch')(function* (id: number) {
      const cmd = yield* commandFor(id);
      yield* notBenchmarking;
      yield* devicesFound(cmd);
      yield* supervisor.switchTo(cmd);
      yield* remember(cmd);
      return yield* supervisor.view;
    });

    /** The profile of the view relaunched, its command read again (its edits taken); the default profile kept. */
    const restart = Effect.gen(function* () {
      yield* notBenchmarking;
      const { profileId } = yield* supervisor.view;
      if (profileId === null) return yield* NoProfileToRestart.make({ message: 'No profile to restart' });
      const cmd = yield* commandFor(profileId);
      yield* devicesFound(cmd);
      yield* supervisor.switchTo(cmd);
      return yield* supervisor.view;
    }).pipe(Effect.withSpan('ServerHandlers.restart'));

    /** llama-server's own `/props`, from the server that answers (ours once ready, sleeping or waking up, or one started by hand). */
    const serverProps = Effect.gen(function* () {
      const state = yield* supervisor.state;
      if (!servesRequests(state)) {
        return yield* ServerNotReady.make({ message: 'Server not ready' });
      }
      const apiKey = yield* supervisor.apiKey;
      return yield* props(baseUrlOf(targetOf(state))).pipe(
        Effect.updateService(LlamaHttp, keyed(apiKey)),
        Effect.provideContext(services),
      );
    }).pipe(Effect.withSpan('ServerHandlers.props'));

    return handlers
      .handle('state', () => supervisor.view)
      .handle('start', ({ payload }) => start(payload.profileId))
      .handle('switch', ({ payload }) => switchTo(payload.profileId))
      .handle('restart', () => restart)
      .handle('stop', () => notBenchmarking.pipe(Effect.andThen(supervisor.stop), Effect.andThen(supervisor.view)))
      .handle('props', () => serverProps)
      .handle('snapshot', () =>
        Effect.all({ server: supervisor.view, logSeq: ring.seq, bootId: Effect.succeed(bootId) }),
      );
  }),
);
