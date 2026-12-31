import { assert, describe, it, layer } from '@effect/vitest';
import type { QualityServer } from '@llama-webui/shared';
import { Effect, Option, Schedule } from 'effect';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { buildCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { FAKE, freePort, pidAlive, qualityStub } from '../testing/llama.ts';
import { ServicesWithoutBench } from '../testing/services.ts';
import { sameConfig, snapshotAt, snapshotOf } from './serverSnapshot.ts';

const PROPS = {
  model_path: '/m.gguf',
  build_info: 'b1-test',
  total_slots: 2,
  default_generation_settings: { n_ctx: 4096, params: { temperature: 0.8 } },
};

const managed = (profileId: number, command: string): QualityServer => ({
  profileId,
  profileName: 'A',
  command,
  modelPath: '/m.gguf',
  props: PROPS,
});

describe('sameConfig', () => {
  it('a managed server: the same profile and command line', () => {
    assert.isTrue(sameConfig(managed(1, 'llama-server -m /m.gguf'), managed(1, 'llama-server -m /m.gguf')));
    assert.isFalse(sameConfig(managed(1, 'llama-server -m /m.gguf'), managed(1, 'llama-server -m /m.gguf -c 8192')));
    assert.isFalse(sameConfig(managed(1, 'llama-server -m /m.gguf'), managed(2, 'llama-server -m /m.gguf')));
    // Pipeable too.
    assert.isTrue(sameConfig(managed(1, 'llama-server'))(managed(1, 'llama-server')));
  });

  it('a run without a profile: one asked of an external server, or whose profile was deleted since', () => {
    // As `QualityRunsRepo` reads them back: no command line for the first, kept for the second.
    const external: QualityServer = { ...managed(1, ''), profileId: null, profileName: null, command: null };
    assert.isFalse(sameConfig(external, external));
    assert.isFalse(sameConfig(external, managed(1, 'llama-server')));
    const orphan: QualityServer = { ...managed(1, 'llama-server'), profileId: null };
    assert.isFalse(sameConfig(orphan, managed(1, 'llama-server')));
  });
});

layer(ServicesWithoutBench, { excludeTestServices: true, buildPerTest: true })('snapshotAt', (it) => {
  it.effect('a server that does not answer, or none, is not ready', () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const silent = yield* Effect.flip(
        snapshotAt({ host: null, port, https: false, prefix: '', apiKey: null, profileId: null, modelPath: null }),
      );
      assert.deepStrictEqual([silent._tag, silent.message], ['ServerNotReady', 'llama-server is not ready']);
      const none = yield* Effect.flip(snapshotOf);
      assert.strictEqual(none._tag, 'ServerNotReady');
    }),
  );

  it.effect('an external server is refused', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({
        props: PROPS,
        reply: () => ({ content: '', finishReason: 'stop', tokens: 0 }),
      });
      const supervisor = yield* Supervisor;
      const detected = yield* supervisor.detectExternal(llama.port);
      assert.isTrue(detected);
      const refused = yield* Effect.flip(snapshotOf);
      assert.deepStrictEqual(
        [refused._tag, refused.message],
        ['ExternalServerRunning', `An external llama-server is running on port ${llama.port}: stop it first`],
      );
    }),
  );

  it.effect('a managed server: its profile and the command line it was launched with', () =>
    Effect.gen(function* () {
      const settings = yield* SettingsRepo;
      const profiles = yield* ProfilesRepo;
      const supervisor = yield* Supervisor;
      yield* settings.patch({ binary: FAKE }).pipe(Effect.orDie);
      const port = yield* freePort;
      const profile = yield* profiles
        .create({ name: 'A', model: 'm.gguf', host: '127.0.0.1', port, args: [], env: {} })
        .pipe(Effect.orDie);
      const cmd = yield* buildCommand({ profile, settings: yield* settings.get });
      yield* supervisor.start(cmd).pipe(Effect.orDie);
      const ready = yield* supervisor.state.pipe(
        Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: (s) => s.kind === 'ready' }),
        Effect.timeout('10 seconds'),
        Effect.orDie,
      );
      const pid = ready.kind === 'ready' ? ready.pid : -1;
      const server = yield* snapshotOf;
      assert.deepStrictEqual([server.profileId, server.profileName, server.command], [profile.id, 'A', cmd.display]);
      assert.strictEqual(server.props.build_info, 'b13468-87a9305f0');
      assert.isTrue(Option.isNone(Option.fromNullishOr(server.props.chat_template)));
      // Another profile at the same address: no command of its own is known.
      const other = yield* snapshotAt({
        host: '127.0.0.1',
        port,
        https: false,
        prefix: '',
        apiKey: null,
        profileId: profile.id + 1,
        modelPath: '/m.gguf',
      });
      assert.deepStrictEqual([other.command, other.profileName], [null, null]);
      yield* supervisor.stop;
      assert.isFalse(pidAlive(pid));
    }),
  );
});
