import { type ModelMemory, type ModelPlacement, paramsFromServerArgs, type ServerState } from '@llama-webui/shared';
import { Array as Arr, Context, Effect, Equal, type FileSystem, Layer, Option, type Path, Ref, Stream } from 'effect';
import { LogRing } from '../logs/LogRing.ts';
import { launchedArgs, PLACEMENT_VARIABLES } from '../memory/serverArgs.ts';
import { variablesInEnvironment } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { WsHub } from '../ws/WsHub.ts';
import { parseBusIds, parseLoad, type ParsedLoad, RELEVANT } from './placementLog.ts';
import { completedBy, placementFromMemory, readSysfsGpus, type SysfsGpu } from './placementMemory.ts';

/**
 * What the placement holds: the last state and SSE memory seen, the published placement, and the last load read of a
 * pid: from its logs, as they told it (what `/models/sse` completes is computed again from its last report), or from
 * `/models/sse` with what its logs told.
 */
interface Held {
  readonly state: ServerState;
  readonly memory: ModelMemory | null;
  readonly current: ModelPlacement | null;
  readonly last: Option.Option<{ readonly pid: number; readonly load: ParsedLoad }>;
  /** A managed model is asleep or has yet to finish waking up. */
  readonly suspended: boolean;
}

/** The PCI address of each device of `placement` that has one. */
const busIdsOf = (placement: ModelPlacement | null): ReadonlyMap<string, string> =>
  new Map(
    Arr.flatMap(placement?.buffers ?? [], (buffer) =>
      buffer.busId === null ? [] : [[buffer.device, buffer.busId] as const],
    ),
  );

/** `state` without its loading `progress`. */
const withoutProgress = (state: ServerState): ServerState => {
  if (!('progress' in state)) return state;
  const { progress: _, ...rest } = state;
  return rest;
};

type Event =
  | { readonly kind: 'state'; readonly state: ServerState }
  | { readonly kind: 'memory'; readonly memory: ModelMemory | null }
  | { readonly kind: 'logs' };

/**
 * How the managed llama-server's model is split across devices, read from the log ring (primary, with PCI busIds,
 * layer counts and P2P) and completed by `/models/sse` `data.memory` where a buffer was not logged. That report is the
 * fallback when startup buffer logs are missing (a profile with `-lv < 4`, or an evicted ring). While
 * sleeping, the model is unloaded from VRAM so the placement is null.
 */
export class Placement extends Context.Service<
  Placement,
  {
    /** The placement of the managed server, null when none runs, while sleeping, or before any placement is known. */
    readonly current: Effect.Effect<ModelPlacement | null>;
  }
>()('@llama-webui/app/server/monitor/Placement') {
  /** Builds `Placement` with an injectable sysfs GPU list (for tests). */
  static readonly layerWith = (options: {
    readonly gpus: Effect.Effect<ReadonlyArray<SysfsGpu>>;
  }): Layer.Layer<Placement, never, Supervisor | LogRing | WsHub> =>
    Layer.effect(
      Placement,
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const ring = yield* LogRing;
        const hub = yield* WsHub;
        const gpus = yield* options.gpus;
        // Subscribed before the first reading: no change between the two is missed.
        const changes = yield* supervisor.changes;
        const memoryChanges = yield* supervisor.memoryChanges;
        const batches = yield* ring.batches;

        // What a server launched here inherits, under the variables of its command.
        const inherited = yield* variablesInEnvironment(PLACEMENT_VARIABLES);
        /** The `-ts` of the last command launched, empty without one. */
        const launchedSplit = Effect.map(
          supervisor.lastCommand,
          Option.match({
            onNone: (): ReadonlyArray<number> => [],
            onSome: ({ argv, env }) => paramsFromServerArgs(launchedArgs({ argv, env, inherited })).params.ts ?? [],
          }),
        );

        /** What to hold once the placement is recomputed from `state`, `memory` and the log ring. */
        const reread = (held: Held, state: ServerState, memory: ModelMemory | null): Effect.Effect<Held> => {
          const next = { state, memory, suspended: false };
          // Neither the log nor the memory of an external server is known.
          if (state.kind === 'idle' || state.kind === 'crashed' || state.kind === 'external') {
            return Effect.succeed({ ...next, current: null, last: Option.none() });
          }
          const kept = Option.filter(held.last, (last) => last.pid === state.pid);
          if (
            state.kind === 'sleeping' ||
            (state.kind !== 'ready' && held.suspended && 'pid' in held.state && held.state.pid === state.pid)
          ) {
            return Effect.succeed({ ...next, current: null, last: kept, suspended: true });
          }
          return Effect.zipWith(ring.since(0), launchedSplit, (lines, split): Held => {
            const remembered = (load: ParsedLoad): Held => ({
              ...next,
              current: load.placement,
              last: Option.some({ pid: state.pid, load }),
            });
            const load = parseLoad({ lines, split });
            const parsed = load?.placement ?? null;
            // The launch line left the ring: what was read of this server while it was there stands.
            const keptLoad = load === null ? Option.map(kept, (last) => last.load) : Option.none();
            const logged = Option.orElse(Option.fromNullishOr(load), () => keptLoad).pipe(
              Option.filter((l) => l.placement.source !== 'sse' && l.placement.buffers.length > 0),
            );
            if (Option.isSome(logged)) {
              return {
                ...next,
                current: memory === null ? logged.value.placement : completedBy({ ...logged.value, memory }),
                last: Option.some({ pid: state.pid, load: logged.value }),
              };
            }
            const known = Option.map(keptLoad, (l) => l.placement);
            // What the logs told beside the sizes (the launch, the layers, P2P, the PCI addresses), with the sizes of
            // `/models/sse`.
            const logs = parsed ?? Option.getOrNull(known);
            if (memory !== null) {
              const fromSse = placementFromMemory({
                memory,
                busIds: parsed === null ? busIdsOf(logs) : parseBusIds(lines),
                gpus,
                ...(logs === null
                  ? {}
                  : {
                      launchSeq: logs.launchSeq,
                      layers: logs.layers,
                      ...(logs.p2p === undefined ? {} : { p2p: logs.p2p }),
                    }),
              });
              if (fromSse !== null) return remembered({ placement: fromSse, beside: new Map() });
            }
            if (load !== null) return remembered(load);
            // Sizes of `/models/sse` without its memory are of a model that is no longer loaded.
            return {
              ...next,
              current: known.pipe(
                Option.filter((p) => p.source !== 'sse'),
                Option.getOrNull,
              ),
              last: kept,
            };
          });
        };

        const nowState = yield* supervisor.state;
        const nowMemory = yield* supervisor.memory;
        const initial = yield* reread(
          { state: nowState, memory: nowMemory, current: null, last: Option.none(), suspended: false },
          nowState,
          nowMemory,
        );
        const held = yield* Ref.make(initial);

        /** Recomputes placement on any state, memory or relevant log batch; publishes when changed. */
        const follow = Effect.fnUntraced(function* (event: Event) {
          const before = yield* Ref.get(held);
          // A new loading progress alone changes nothing of the placement: no reread of the ring.
          if (event.kind === 'state' && Equal.equals(withoutProgress(event.state), withoutProgress(before.state))) {
            yield* Ref.set(held, { ...before, state: event.state });
            return;
          }
          const nextState = event.kind === 'state' ? event.state : before.state;
          const nextMemory = event.kind === 'memory' ? event.memory : before.memory;
          const next = yield* reread(before, nextState, nextMemory);
          yield* Ref.set(held, next);
          if (!Equal.equals(next.current, before.current)) {
            yield* hub.publish({ type: 'placement', payload: next.current });
          }
        });

        yield* Stream.mergeAll(
          [
            Stream.map(changes, (state): Event => ({ kind: 'state', state })),
            Stream.map(memoryChanges, (memory): Event => ({ kind: 'memory', memory })),
            batches.pipe(
              Stream.filter(Arr.some((line) => RELEVANT.test(line.text))),
              Stream.map((): Event => ({ kind: 'logs' })),
            ),
          ],
          { concurrency: 'unbounded' },
        ).pipe(Stream.runForEach(follow), Effect.forkScoped);

        return Placement.of({
          current: Ref.get(held).pipe(Effect.map((h) => h.current)),
        });
      }),
    );

  /** Reads placement from the log ring and `/models/sse`, resolving single-GPU PCI busIds from sysfs. */
  static readonly layer: Layer.Layer<
    Placement,
    never,
    Supervisor | LogRing | WsHub | FileSystem.FileSystem | Path.Path
  > = Layer.unwrap(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      return Placement.layerWith({ gpus: readSysfsGpus().pipe(Effect.provideContext(ctx)) });
    }),
  );
}
