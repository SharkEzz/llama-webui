import { Api, type SettingsPatched } from '@llama-webui/shared';
import { Effect, Equal } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Downloads } from '../downloads/Downloads.ts';
import { Monitor, monitorSettingsOf } from '../monitor/Monitor.ts';
import { SettingsRepo } from './SettingsRepo.ts';

/**
 * `GET /api/settings` and `PATCH /api/settings`, on the repository; a patch that changes what the monitor or the
 * download queue follows is then handed to them.
 */
export const SettingsHandlers = HttpApiBuilder.group(
  Api,
  'settings',
  Effect.fn(function* (handlers) {
    const repo = yield* SettingsRepo;
    const monitor = yield* Monitor;
    const downloads = yield* Downloads;

    /**
     * The patch saved, then applied to the download queue and the monitor when their settings changed (both read what
     * is stored); a monitor change that could not be applied is saved all the same, with a warning.
     */
    const patch = Effect.fn('SettingsHandlers.patch')(function* (payload: Readonly<Record<string, unknown>>) {
      const before = yield* repo.get;
      const next = yield* repo.patch(payload);
      if (before.maxConcurrentDownloads !== next.maxConcurrentDownloads) {
        yield* downloads.configure;
      }
      if (Equal.equals(monitorSettingsOf(before), monitorSettingsOf(next))) return next;
      return yield* monitor.configure.pipe(
        Effect.as<SettingsPatched>(next),
        // A 500 would say the change was lost.
        Effect.catchTag('CollectorsNotApplied', (error) => {
          const warning = `Saved, but the monitor could not apply it: ${error.message}`;
          return Effect.as(Effect.logWarning(warning), { ...next, warning });
        }),
      );
    });

    return handlers.handle('get', () => repo.get).handle('patch', ({ payload }) => patch(payload));
  }),
);
