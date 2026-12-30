import { Api, NoMemoryMap } from '@llama-webui/shared';
import { Array as Arr, Effect, Option } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Memory } from './Memory.ts';

/** The memory map of the loaded model, and the tensors of one of its layers. */
export const MemoryHandlers = HttpApiBuilder.group(
  Api,
  'memory',
  Effect.fn(function* (handlers) {
    const memory = yield* Memory;

    const tensors = Effect.fn('MemoryHandlers.tensors')(function* (layer: number | null) {
      const layout = yield* memory.current;
      if (Option.isNone(layout)) return yield* NoMemoryMap.make({ message: 'No model is loaded' });
      return Arr.flatMap(layout.value.tensors, (t) => (t.layer === layer ? [t.tensor] : []));
    });

    return handlers
      .handle('map', () =>
        Effect.map(memory.current, (layout) =>
          layout.pipe(
            Option.map((l) => l.map),
            Option.getOrNull,
          ),
        ),
      )
      .handle('tensors', ({ query }) => tensors(query.layer ?? null));
  }),
);
