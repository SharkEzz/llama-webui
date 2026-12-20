import { assert, layer } from '@effect/vitest';
import { Api, DEFAULT_SETTINGS, DownloadNotFound } from '@llama-webui/shared';
import { Context, Effect, Layer, Number as Num, Ref } from 'effect';
import { HttpServer } from 'effect/http';
import { HttpApiTest } from 'effect/http-api';
import { CollectorsNotApplied } from '../collectors/Collectors.ts';
import * as Db from '../db/Db.ts';
import { Downloads } from '../downloads/Downloads.ts';
import { RequestErrorsLive } from '../http/RequestErrors.ts';
import { Monitor } from '../monitor/Monitor.ts';
import { SettingsHandlers } from './http.ts';
import { SettingsRepo } from './SettingsRepo.ts';

const makeClient = HttpApiTest.groups(Api, ['settings']);

/** How many times `Downloads.configure` was called by the settings handler. */
class DownloadsConfigured extends Context.Service<DownloadsConfigured, Ref.Ref<number>>()(
  '@llama-webui/app/server/settings/http.test/DownloadsConfigured',
) {}

const RecordingDownloads = Layer.effect(
  Downloads,
  Effect.gen(function* () {
    const count = yield* DownloadsConfigured;
    return Downloads.of({
      list: Effect.succeed({ items: [], live: [] }),
      enqueue: () => Effect.succeed([]),
      retry: () => Effect.fail(DownloadNotFound.make({ message: 'Download not found' })),
      remove: () => Effect.fail(DownloadNotFound.make({ message: 'Download not found' })),
      clear: Effect.succeed(0),
      configure: Ref.update(count, Num.increment),
    });
  }),
).pipe(Layer.provideMerge(Layer.effect(DownloadsConfigured, Ref.make(0))));

/** The handlers on a new in-memory database, `monitor` and a recording `Downloads`; repositories kept for tests. */
const handlersOn = (monitor: Layer.Layer<Monitor>) =>
  Layer.mergeAll(
    SettingsHandlers.pipe(
      Layer.provideMerge(Layer.mergeAll(SettingsRepo.layer, monitor, RecordingDownloads)),
      Layer.provide(Db.layerAt(':memory:')),
      Layer.provideMerge(RequestErrorsLive),
    ),
    HttpServer.layerServices,
  );

/** A monitor that refuses every change of the settings, as the collectors do when one of their parts breaks. */
const Refusing = Layer.effect(
  Monitor,
  Effect.gen(function* () {
    const stub = yield* Monitor;
    return Monitor.of({
      ...stub,
      configure: Effect.fail(CollectorsNotApplied.make({ message: 'NVML init failed' })),
    });
  }),
).pipe(Layer.provide(Monitor.layerStub));

layer(handlersOn(Monitor.layerStub))('SettingsApi', (it) => {
  it.effect('GET gives the settings, PATCH the settings after the patch', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const initial = yield* client.settings.get();
      assert.deepStrictEqual(initial, DEFAULT_SETTINGS);
      const patched = yield* client.settings.patch({ payload: { theme: 'dark', collectors: { nvml: false } } });
      assert.strictEqual(patched.theme, 'dark');
      assert.deepStrictEqual(patched.collectors, { nvml: false, system: true, disk: true });
      const read = yield* client.settings.get();
      assert.deepStrictEqual(read, patched);
    }),
  );

  it.effect('PATCH with an invalid field fails with SettingsInvalid', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const refused = yield* Effect.flip(client.settings.patch({ payload: { historySeconds: 5 } }));
      assert(refused._tag === 'SettingsInvalid');
      assert.deepStrictEqual(refused.issues, [{ path: ['historySeconds'], message: 'Between 30 and 1800 s' }]);
    }),
  );

  it.effect('pollIntervalMs is capped at 60 s (#37)', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      assert.strictEqual(
        (yield* client.settings.patch({ payload: { pollIntervalMs: 60_000 } })).pollIntervalMs,
        60_000,
      );
      const refused = yield* Effect.flip(client.settings.patch({ payload: { pollIntervalMs: 3_600_000 } }));
      assert(refused._tag === 'SettingsInvalid');
      assert.strictEqual((yield* client.settings.get()).pollIntervalMs, 60_000);
      assert.strictEqual(DEFAULT_SETTINGS.pollIntervalMs, 1000);
    }),
  );

  it.effect('maxConcurrentDownloads is bounded to 1–5 and reconfigures downloads only when it changes (#223)', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const configured = yield* DownloadsConfigured;
      const before = yield* Ref.get(configured);

      const unchanged = yield* client.settings.patch({ payload: { theme: 'light' } });
      assert.strictEqual(unchanged.theme, 'light');
      const afterTheme = yield* Ref.get(configured);
      assert.strictEqual(afterTheme, before);

      const updated = yield* client.settings.patch({ payload: { maxConcurrentDownloads: 3 } });
      assert.strictEqual(updated.maxConcurrentDownloads, 3);
      const afterUpdate = yield* Ref.get(configured);
      assert.strictEqual(afterUpdate, before + 1);

      // Same value again: not handed to downloads.
      yield* client.settings.patch({ payload: { maxConcurrentDownloads: 3 } });
      const afterSame = yield* Ref.get(configured);
      assert.strictEqual(afterSame, before + 1);

      const refused = yield* Effect.flip(client.settings.patch({ payload: { maxConcurrentDownloads: 6 } }));
      assert(refused._tag === 'SettingsInvalid');
      assert.deepStrictEqual(refused.issues, [{ path: ['maxConcurrentDownloads'], message: 'Between 1 and 5' }]);
      assert.strictEqual((yield* client.settings.get()).maxConcurrentDownloads, 3);
    }),
  );
});

layer(handlersOn(Refusing))('SettingsApi with a monitor that refuses the change', (it) => {
  it.effect('PATCH /api/settings: saved but not applied by the monitor is a 200 with a warning, not a 500 (#35)', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const patched = yield* client.settings.patch({ payload: { pollIntervalMs: 2000 } });
      assert.strictEqual(patched.pollIntervalMs, 2000);
      assert.strictEqual(patched.warning, 'Saved, but the monitor could not apply it: NVML init failed');
      const stored = yield* (yield* SettingsRepo).get;
      assert.strictEqual(stored.pollIntervalMs, 2000);
    }),
  );

  it.effect('PATCH /api/settings: a change of what the monitor does not follow is not handed to it', () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      // The theme and the port: no warning, the monitor is not asked.
      const patched = yield* client.settings.patch({ payload: { theme: 'dark', port: 9000 } });
      assert.strictEqual(patched.port, 9000);
      assert.isUndefined(patched.warning);
      // The same value again for a field it follows: nothing changed for it either.
      const same = yield* client.settings.patch({ payload: { pollIntervalMs: patched.pollIntervalMs } });
      assert.isUndefined(same.warning);
      const hidden = yield* client.settings.patch({ payload: { hiddenGpus: ['0000:01:00.0'] } });
      assert.strictEqual(hidden.warning, 'Saved, but the monitor could not apply it: NVML init failed');
    }),
  );
});
