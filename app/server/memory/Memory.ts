import {
  LAUNCH_LOG_PREFIX,
  type LaunchLayout,
  launchLayout,
  parseCmdline,
  type ServerState,
} from '@llama-webui/shared';
import { Array as Arr, Context, Effect, FileSystem, Layer, Option, Path, Ref, Stream, String as Str } from 'effect';
import { LogRing } from '../logs/LogRing.ts';
import { GgufReader } from '../models/GgufReader.ts';
import { Placement } from '../monitor/Placement.ts';
import { variablesInEnvironment } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { DryRuns } from './DryRuns.ts';
import { type MemoryLayout, memoryLayout } from './layout.ts';
import { argsOfEnvironment, modelOfArgs, PLACEMENT_VARIABLES, serverCommand } from './serverArgs.ts';

/** The layout read from the log of a managed server, by its pid: the ring forgets those lines in time. */
interface Read {
  readonly pid: number;
  readonly launch: LaunchLayout;
}

/** The server whose model is mapped: its command, its folder, and what llama-webui knows of its launch. */
interface Target {
  readonly argv: ReadonlyArray<string>;
  /** What its environment sets, as arguments; not known of an external server. */
  readonly byEnvironment: ReadonlyArray<string>;
  readonly cwd: string;
  readonly launch: LaunchLayout;
  readonly dryRun: Effect.Success<ReturnType<DryRuns['Service']['of']>>;
}

const NO_LAUNCH: LaunchLayout = { devices: [], rules: [] };

/** The memory of the loaded model, tensor by tensor (`GET /api/memory-map`). */
export class Memory extends Context.Service<
  Memory,
  {
    /**
     * What the buffers of the ready server hold; none without one, before its buffers are known, or when its model or
     * its command cannot be read.
     */
    readonly current: Effect.Effect<Option.Option<MemoryLayout>>;
  }
>()('@llama-webui/app/server/memory/Memory') {
  /** The command of a server started by hand is read from `procRoot`. */
  static readonly layerWith = (options: {
    readonly procRoot: string;
  }): Layer.Layer<
    Memory,
    never,
    Supervisor | Placement | DryRuns | LogRing | GgufReader | FileSystem.FileSystem | Path.Path
  > =>
    Layer.effect(
      Memory,
      Effect.gen(function* () {
        const supervisor = yield* Supervisor;
        const placement = yield* Placement;
        const dryRuns = yield* DryRuns;
        const ring = yield* LogRing;
        const reader = yield* GgufReader;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const read = yield* Ref.make(Option.none<Read>());
        const changes = yield* supervisor.changes;

        // What a server launched here inherits, under the variables of its command.
        const inherited = yield* variablesInEnvironment(PLACEMENT_VARIABLES);

        /** What the log says of the launch of `pid`, kept from the first time it was ready. */
        const launchOf = Effect.fnUntraced(function* (pid: number) {
          const known = yield* Ref.get(read).pipe(Effect.map(Option.filter((r) => r.pid === pid)));
          if (Option.isSome(known)) return known.value.launch;
          const lines = yield* ring.since(0);
          const texts = Arr.map(lines, (line) => line.text);
          const launch = Option.match(Arr.findLastIndex(texts, Str.startsWith(LAUNCH_LOG_PREFIX)), {
            onNone: () => NO_LAUNCH,
            onSome: (start) => launchLayout(Arr.drop(texts, start + 1)),
          });
          yield* Ref.set(read, Option.some({ pid, launch }));
          return launch;
        });

        yield* changes.pipe(
          Stream.runForEach((state) => (state.kind === 'ready' ? launchOf(state.pid) : Effect.void)),
          Effect.forkScoped,
        );

        /** The command and the folder of the process `pid`, as the kernel tells them. */
        const externalTarget = Effect.fnUntraced(function* (pid: number) {
          const dir = path.join(options.procRoot, String(pid));
          const cmdline = yield* fs.readFileString(path.join(dir, 'cmdline'));
          const cwd = yield* fs.readLink(path.join(dir, 'cwd'));
          const target: Target = {
            argv: parseCmdline(cmdline),
            byEnvironment: [],
            cwd,
            launch: NO_LAUNCH,
            dryRun: Option.none(),
          };
          return target;
        });

        const targetOf = Effect.fnUntraced(function* (state: ServerState) {
          if (state.kind === 'external')
            return state.pid === null ? Option.none<Target>() : yield* Effect.option(externalTarget(state.pid));
          if (state.kind !== 'ready') return Option.none<Target>();
          const command = yield* supervisor.lastCommand;
          if (Option.isNone(command)) return Option.none<Target>();
          const { argv, cwd, env } = command.value;
          const byEnvironment = argsOfEnvironment({ ...inherited, ...env });
          const launch = yield* launchOf(state.pid);
          const dryRun = yield* dryRuns.of(command.value);
          return Option.some<Target>({ argv, byEnvironment, cwd, launch, dryRun });
        });

        const current = Effect.gen(function* () {
          const buffers = yield* placement.current;
          const state = yield* supervisor.state;
          const target = yield* targetOf(state);
          if (buffers === null || Option.isNone(target)) return Option.none<MemoryLayout>();
          const { argv, byEnvironment, cwd, launch, dryRun } = target.value;
          const args = [...byEnvironment, ...serverCommand(argv).args];
          const file = modelOfArgs(args);
          if (Option.isNone(file)) return Option.none<MemoryLayout>();
          const model = yield* reader.read(path.resolve(cwd, file.value)).pipe(
            Effect.tapError((error) => Effect.logWarning(`no memory map: ${error.message}`)),
            Effect.option,
          );
          return Option.flatMap(model, (m) => memoryLayout({ model: m, args, placement: buffers, launch, dryRun }));
        }).pipe(Effect.withSpan('Memory.current'));

        return Memory.of({ current });
      }),
    );

  static readonly layer = Memory.layerWith({ procRoot: '/proc' });
}
