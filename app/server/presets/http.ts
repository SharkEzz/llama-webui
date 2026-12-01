import { Api } from '@llama-webui/shared';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { textAttachment } from '../http/attachment.ts';
import { Presets } from './Presets.ts';

/** The endpoints of `/api/tuning/presets`, on the `Presets` service. */
export const PresetsHandlers = HttpApiBuilder.group(
  Api,
  'presets',
  Effect.fn(function* (handlers) {
    const presets = yield* Presets;
    return handlers
      .handle('list', () => presets.list)
      .handle('create', ({ payload }) => presets.create(payload.source))
      .handle('importOne', ({ payload }) => presets.importFile(payload.source))
      .handle('get', ({ params }) => presets.get(params.slug))
      .handle('update', ({ params, payload }) => presets.update({ slug: params.slug, source: payload.source }))
      .handle('remove', ({ params }) => presets.remove(params.slug))
      .handle('duplicate', ({ params }) => presets.duplicate(params.slug))
      .handle('exportOne', ({ params }) =>
        Effect.map(presets.get(params.slug), (preset) =>
          textAttachment({ filename: `${preset.slug}.preset`, body: preset.source }),
        ),
      );
  }),
);
