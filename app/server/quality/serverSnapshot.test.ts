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

const external = (props: Record<string, unknown> = PROPS): QualityServer => ({
  profileId: null,
  profileName: null,
  command: null,
  modelPath: '/m.gguf',
  props,
});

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
    // A managed run and an external server are never the same.
    assert.isFalse(sameConfig(managed(1, 'llama-server -m /m.gguf'), external()));
  });

  it('an external server: the same model, build, slot context and default sampling', () => {
    // Other keys (the slots) do not count.
    assert.isTrue(sameConfig(external(), external({ ...PROPS, total_slots: 4 })));
    assert.isFalse(sameConfig(external(), external({ ...PROPS, model_path: '/other.gguf' })));
    assert.isFalse(sameConfig(external(), external({ ...PROPS, build_info: 'b2-test' })));
    const settings = (nCtx: number, temperature: number) => ({
      ...PROPS,
      default_generation_settings: { n_ctx: nCtx, params: { temperature } },
    });
    assert.isFalse(sameConfig(external(), external(settings(8192, 0.8))));
    assert.isFalse(sameConfig(external(), external(settings(4096, 0.2))));
    assert.isTrue(sameConfig(external(), external(settings(4096, 0.8))));
    // Pipeable too.
    assert.isTrue(sameConfig(external())(external()));
  });

  it('a managed run whose profile was deleted is not the configuration of an external server', () => {
    // As `QualityRunsRepo` reads it back: `profile_id` gone to null, the command line and the props kept.
    const orphan: QualityServer = { ...managed(1, 'llama-server -m /m.gguf'), profileId: null };
    assert.isFalse(sameConfig(orphan, external()));
    assert.isFalse(sameConfig(external(), orphan));
  });
});

layer(ServicesWithoutBench, { excludeTestServices: true, buildPerTest: true })('snapshotAt', (it) => {
  it.effect('an external server: the props that describe it, its model from them', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({
        props: { ...PROPS, chat_template: '{{ messages }}', modalities: { vision: false } },
        reply: () => ({ content: '', finishReason: 'stop', tokens: 0 }),
      });
      const server = yield* snapshotAt({
        host: null,
        port: llama.port,
        https: false,
        apiKey: null,
        profileId: null,
        modelPath: null,
      });
      assert.deepStrictEqual(server, {
        profileId: null,
        profileName: null,
        command: null,
        modelPath: '/m.gguf',
        props: PROPS,
      });
    }),
  );

  it.effect('a router is refused, and a server that does not answer is not ready', () =>
    Effect.gen(function* () {
      const llama = yield* qualityStub({
        props: { ...PROPS, role: 'router' },
        reply: () => ({ content: '', finishReason: 'stop', tokens: 0 }),
      });
      const router = yield* Effect.flip(
        snapshotAt({ host: null, port: llama.port, https: false, apiKey: null, profileId: null, modelPath: null }),
      );
      assert.deepStrictEqual(
        [router._tag, router.message],
        ['QualityServerUnsupported', 'An external llama-server in router mode is not supported: load one model'],
      );
      const port = yield* freePort;
      const silent = yield* Effect.flip(
        snapshotAt({ host: null, port, https: false, apiKey: null, profileId: null, modelPath: null }),
      );
      assert.deepStrictEqual([silent._tag, silent.message], ['ServerNotReady', 'llama-server is not ready']);
      const none = yield* Effect.flip(snapshotOf);
      assert.strictEqual(none._tag, 'ServerNotReady');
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
