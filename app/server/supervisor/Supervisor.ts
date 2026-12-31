import {
  activeProfileId,
  type ModelMemory,
  type ModelsSseEvent,
  OperationInProgress,
  type PickedMoeCache,
  pickedMoeCache,
  PortInUse,
  ServerAlreadyRunning,
  type ServerState,
  serverView,
  type ServerView,
  stateLoadProgress,
  onlyUnixSockets,
  UNIX_SOCKET_MESSAGE,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Equal,
  Fiber,
  FileSystem,
  Layer,
  Metric,
  Option,
  type Path,
  Predicate,
  PubSub,
  Scope,
  Semaphore,
  Stream,
  String as Str,
  SynchronizedRef,
} from 'effect';
import { ChildProcess, type ChildProcessSpawner } from 'effect/process';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { sanitizeLoadProgress, streamModelsSse } from '../llama/modelsSse.ts';
import { health, type Located, locate, targetOf } from '../llama/probes.ts';
import { findLlamaServerPid, isAlive } from '../llama/procScan.ts';
import { isIdleNoise, linesOf } from '../logs/lines.ts';
import { LogRing } from '../logs/LogRing.ts';
import { DryRuns } from '../memory/DryRuns.ts';
import { causeMessage, type Ending, endingOf } from '../process/ending.ts';
import { FORCE_KILL_AFTER, type Followed, followProgram } from '../process/followed.ts';
import { stopGently } from '../process/stopGently.ts';
import { LlamaMetrics } from '../runtime/Metrics.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { WsHub } from '../ws/WsHub.ts';
import { type BuiltCommand, launchLines } from './command.ts';

/** The process llama-webui runs, while it runs. */
interface Running {
  /** The process, its readers and its SSE/health watcher; `ended` once its exit was handled and its scope closed. */
  readonly program: Followed;
  readonly cmd: BuiltCommand;
}

/** What the supervisor holds: the state, the last command launched, the running process and its SSE memory. */
interface Held {
  readonly state: ServerState;
  readonly last: Option.Option<BuiltCommand>;
  /** What `--moe-cache-fit` picked for `last`; null until llama-server logs it. */
  readonly moeCache: PickedMoeCache | null;
  readonly proc: Option.Option<Running>;
  /** The command of the start or switch in progress. */
  readonly launching: Option.Option<BuiltCommand>;
  /** Active memory breakdown from `/models/sse`; null when not loaded, sleeping, or unsupported. */
  readonly memory: ModelMemory | null;
  /** Last memory breakdown received from `/models/sse` for this server, restored on wakeup from sleep. */
  readonly lastLoadedMemory: ModelMemory | null;
}

const exitedLine = ({ code, signal }: Ending) =>
  `[llama-webui] llama-server exited (code ${code ?? '-'}${signal === null ? '' : `, ${signal}`})`;

/** The fields of a state of a launched server. */
const launchedOf = (cmd: BuiltCommand, pid: number) => ({
  profile: cmd.profileName,
  profileId: cmd.profileId,
  pid,
  host: cmd.host,
  port: cmd.port,
  ...(cmd.https ? { https: true as const } : {}),
  ...(Str.isEmpty(cmd.prefix) ? {} : { prefix: cmd.prefix }),
});

/** A llama-server llama-webui did not start: its port, whether it speaks HTTPS, and its pid when it is known. */
interface External {
  readonly port: number;
  readonly https: boolean;
  readonly pid: number | null;
}

/** The fields of the state of an external server. */
const externalOf = ({ port, https, pid }: External) => ({
  kind: 'external' as const,
  pid,
  port,
  ...(https ? { https: true as const } : {}),
});

const isSameExternal = (state: ServerState, { port, pid }: Pick<External, 'port' | 'pid'>): boolean =>
  state.kind === 'external' && state.port === port && state.pid === pid;

/** The llama-server llama-webui runs: its state, one lifecycle operation at a time, the process in a scope of its own. */
export class Supervisor extends Context.Service<
  Supervisor,
  {
    readonly state: Effect.Effect<ServerState>;
    /** The last command launched (kept after a stop), none before any launch. */
    readonly lastCommand: Effect.Effect<Option.Option<BuiltCommand>>;
    /**
     * The command of the start or switch in progress, none otherwise. `state` says nothing of a launch before its
     * process runs: it stays `idle` for the seconds of the dry run.
     */
    readonly launching: Effect.Effect<Option.Option<BuiltCommand>>;
    /** The profiles that must not go away: the one of the server that runs and the one being launched. */
    readonly profilesInUse: Effect.Effect<ReadonlyArray<number>>;
    readonly view: Effect.Effect<ServerView>;
    /**
     * The API key the active server asks for: the one a managed server was launched with, that of the settings for an
     * external one, null without a key or a server. Apart from `state`, which clients receive.
     */
    readonly apiKey: Effect.Effect<string | null>;
    /** Every new state from the subscription on, in the order of the changes; subscribed when the effect runs. */
    readonly changes: Effect.Effect<Stream.Stream<ServerState>, never, Scope.Scope>;
    /** Memory breakdown reported by `/models/sse` for the managed server; null when unavailable or sleeping. */
    readonly memory: Effect.Effect<ModelMemory | null>;
    /** Every change of `memory` from the subscription on, in order. */
    readonly memoryChanges: Effect.Effect<Stream.Stream<ModelMemory | null>, never, Scope.Scope>;
    readonly start: (cmd: BuiltCommand) => Effect.Effect<void, OperationInProgress | ServerAlreadyRunning | PortInUse>;
    /** Stops the managed server, then launches `cmd`, as one operation. */
    readonly switchTo: (cmd: BuiltCommand) => Effect.Effect<void, OperationInProgress | PortInUse>;
    /** Waits for the operation in progress, then stops the managed server; never touches an external one. */
    readonly stop: Effect.Effect<void>;
    /** A llama-server on `port` that llama-webui did not start: the state becomes `external`. */
    readonly detectExternal: (port: number) => Effect.Effect<boolean>;
    /** Leaves the `external` state once that server is gone. */
    readonly recheckExternal: Effect.Effect<void>;
  }
>()('@llama-webui/app/server/supervisor/Supervisor') {
  /**
   * The supervisor: a stop sends SIGTERM, then SIGKILL after `killTimeout`; a starting server follows `/models/sse`
   * (single-model mode, llama.cpp PR #32398) while polling `/health` every `healthPoll` during cold startup;
   * the pid of a server started by hand is read from `procRoot`. The end of the layer stops the managed server; an
   * exit of llama-webui without its finalizers kills it (SIGKILL).
   */
  static readonly layerWith = (options: {
    readonly killTimeout: Duration.Input;
    readonly healthPoll: Duration.Input;
    readonly procRoot?: string;
  }): Layer.Layer<
    Supervisor,
    never,
    | LogRing
    | WsHub
    | SettingsRepo
    | LlamaHttp
    | DryRuns
    | ChildProcessSpawner.ChildProcessSpawner
    | FileSystem.FileSystem
    | Path.Path
  > =>
    Layer.effect(
      Supervisor,
      Effect.gen(function* () {
        const ring = yield* LogRing;
        const hub = yield* WsHub;
        const settings = yield* SettingsRepo;
        const fs = yield* FileSystem.FileSystem;
        const dryRuns = yield* DryRuns;
        const context = yield* Effect.context<
          LlamaHttp | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
        >();
        const killTimeout = Duration.fromInputUnsafe(options.killTimeout);
        const procRoot = options.procRoot ?? '/proc';

        const held = yield* SynchronizedRef.make<Held>({
          state: { kind: 'idle' },
          last: Option.none(),
          moeCache: null,
          proc: Option.none(),
          launching: Option.none(),
          memory: null,
          lastLoadedMemory: null,
        });
        const lock = yield* Semaphore.make(1);
        /** Done when the layer ends: a dry run in progress is left there. */
        const closing = yield* Deferred.make<void>();
        const states = yield* PubSub.unbounded<ServerState>();
        const memories = yield* PubSub.unbounded<ModelMemory | null>();

        // Last resort: an exit of llama-webui without its finalizers (an uncaught error) still kills llama-server.
        // A plain variable, read by a synchronous handler.
        let livePid: number | null = null;
        const killLive = () => {
          if (livePid === null) return;
          try {
            process.kill(livePid, 'SIGKILL');
          } catch {
            // Already gone.
          }
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => process.on('exit', killLive)),
          () => Effect.sync(() => process.off('exit', killLive)),
        );

        // The operations and the exit watchers run in fibers of their own, in a scope the end of the layer closes
        // after it stopped llama-server: a caller that goes away does not end an operation.
        const layerScope = yield* Effect.scope;
        const ops = yield* Scope.fork(layerScope);

        /**
         * The one way the state changes: `f` sees what is held and answers what to hold instead, or none (the state is
         * no longer the one its caller saw). A new state is published as `server-state` and to `changes`, what
         * `--moe-cache-fit` picked as `server-state` alone, and a new memory breakdown to `memoryChanges`, under the same
         * lock: clients and subscribers get updates in order.
         * Answers whether `f` changed anything.
         */
        const change = (f: (now: Held) => Option.Option<Held>): Effect.Effect<boolean> =>
          SynchronizedRef.modifyEffect(held, (now) =>
            Option.match(f(now), {
              onNone: () => Effect.succeed([false, now] as const),
              onSome: (next) => {
                const stateChanged = !Equal.equals(next.state, now.state);
                const memoryChanged = !Equal.equals(next.memory, now.memory);
                return Effect.gen(function* () {
                  if (stateChanged || !Equal.equals(next.moeCache, now.moeCache)) {
                    yield* hub.publish({ type: 'server-state', payload: viewOf(next) });
                  }
                  if (stateChanged) {
                    yield* PubSub.publish(states, next.state);
                    yield* measured(now.state, next.state);
                  }
                  if (memoryChanged) {
                    yield* PubSub.publish(memories, next.memory);
                  }
                  return [true, next] as const;
                });
              },
            }),
          );

        /** The metrics of a change of state: the state entered, whether it is ready, and how long a launch took. */
        const measured = Effect.fnUntraced(function* (before: ServerState, after: ServerState) {
          if (before.kind !== after.kind) {
            yield* Metric.update(LlamaMetrics.transitions, after.kind);
            yield* Metric.update(LlamaMetrics.ready, after.kind === 'ready' ? 1 : 0);
          }
          // A wake-up from sleep reloads the model of a running server: not a launch.
          if (before.kind === 'starting' && before.waking !== true && after.kind === 'ready') {
            yield* Metric.update(LlamaMetrics.startup, Duration.millis(after.since - before.since));
          }
        });

        const viewOf = (h: Held): ServerView =>
          serverView({ state: h.state, last: Option.getOrNull(h.last), moeCache: h.moeCache });

        /** The API key of an external server, as the settings are now; an empty one is none. */
        const externalKey = Effect.map(settings.get, ({ apiKey }) => (apiKey === '' ? null : apiKey));

        const isThis = (running: Running) => (h: Held) => Option.exists(h.proc, (p) => p.program === running.program);

        /**
         * Handles the exit of `running`, once its readers were joined (at most 1 s, `followProgram`): logs the exit,
         * sets `idle` after a stop or `crashed` otherwise. Its scope is closed next, then `ended` completes.
         */
        const exited = (running: Running, ending: Ending): Effect.Effect<void> =>
          Effect.gen(function* () {
            yield* ring.push(exitedLine(ending));
            const at = yield* Clock.currentTimeMillis;
            yield* change((now) =>
              isThis(running)(now)
                ? Option.some({
                    ...now,
                    proc: Option.none(),
                    memory: null,
                    lastLoadedMemory: null,
                    state:
                      now.state.kind === 'stopping'
                        ? { kind: 'idle' }
                        : {
                            kind: 'crashed',
                            profile: running.cmd.profileName,
                            profileId: running.cmd.profileId,
                            exitCode: ending.code,
                            signal: ending.signal,
                            at,
                          },
                  })
                : Option.none(),
            );
            if (livePid === running.program.handle.pid) livePid = null;
          });

        /** A launch that ended before llama-server ran: the ring says why, the state is `crashed` with the message. */
        const launchFailed = Effect.fnUntraced(function* (cmd: BuiltCommand, message: string) {
          yield* ring.push(`[llama-webui] launch failed: ${message}`);
          const at = yield* Clock.currentTimeMillis;
          yield* change((now) =>
            Option.some({
              ...now,
              memory: null,
              lastLoadedMemory: null,
              state: {
                kind: 'crashed',
                profile: cmd.profileName,
                profileId: cmd.profileId,
                exitCode: null,
                signal: null,
                at,
                message,
              },
            }),
          );
        });

        /** Keeps what `--moe-cache-fit` picked for `running`, when `line` says it. */
        const keepPicked = (running: Running, line: string): Effect.Effect<unknown> => {
          const args = pickedMoeCache(line);
          if (args === null) return Effect.void;
          return change((now) =>
            isThis(running)(now)
              ? Option.some({ ...now, moeCache: { args, profileUpdatedAt: running.cmd.profileUpdatedAt } })
              : Option.none(),
          );
        };

        /** What `running` writes to one of its streams, line by line, into the ring (the idle noise left out). */
        const read = (running: Running, bytes: Stream.Stream<Uint8Array, unknown>) =>
          linesOf(bytes).pipe(
            Stream.filter((line) => !isIdleNoise(line)),
            Stream.runForEach((line) => Effect.andThen(ring.push(line), keepPicked(running, line))),
            Effect.ignore,
          );

        /** Polls independently of SSE during cold startup. A wakeup relies on SSE because /health also answers in sleep. */
        const pollStartup = Effect.fnUntraced(function* (running: Running, startedAt: number) {
          const { host, port, https, prefix } = running.cmd;
          const target = { host, port, https, prefix };
          const isColdStart = (now: Held) =>
            isThis(running)(now) && now.state.kind === 'starting' && now.state.since === startedAt;
          for (;;) {
            yield* Effect.sleep(options.healthPoll);
            const current = yield* SynchronizedRef.get(held);
            if (!isColdStart(current)) return;
            const status = yield* health(target);
            if (!Option.contains(status, 200)) continue;
            const since = yield* Clock.currentTimeMillis;
            yield* change((now) =>
              isColdStart(now)
                ? Option.some({
                    ...now,
                    state: { kind: 'ready', ...launchedOf(running.cmd, running.program.handle.pid), since },
                  })
                : Option.none(),
            );
            return;
          }
        }, Effect.provideContext(context));

        /** Applies one `/models/sse` event to a managed server's state and memory. */
        const applyManagedEvent = Effect.fnUntraced(function* (running: Running, event: ModelsSseEvent) {
          if (event.event !== 'status_change') return;
          const nowMs = yield* Clock.currentTimeMillis;
          yield* change((now) => {
            if (!isThis(running)(now) || now.state.kind === 'stopping') return Option.none();
            if (event.status === 'loading') {
              const progress =
                event.progress === undefined
                  ? undefined
                  : sanitizeLoadProgress({ progress: event.progress, previous: stateLoadProgress(now.state) });
              if (now.state.kind === 'starting') {
                if (progress === undefined || Equal.equals(now.state.progress, progress)) return Option.none();
                return Option.some({ ...now, state: { ...now.state, progress } });
              }
              if (now.state.kind === 'sleeping') {
                // llama-server queues the requests it receives while it reloads: the state still serves them.
                return Option.some({
                  ...now,
                  memory: null,
                  state: {
                    kind: 'starting',
                    ...launchedOf(running.cmd, running.program.handle.pid),
                    since: nowMs,
                    ...(progress === undefined ? {} : { progress }),
                    waking: true,
                  },
                });
              }
              return Option.none();
            }
            if (event.status === 'loaded') {
              const lastLoadedMemory = event.memory ?? now.lastLoadedMemory;
              const memory = event.memory ?? now.lastLoadedMemory;
              if (now.state.kind === 'starting' || now.state.kind === 'sleeping') {
                return Option.some({
                  ...now,
                  memory,
                  lastLoadedMemory,
                  state: { kind: 'ready', ...launchedOf(running.cmd, running.program.handle.pid), since: nowMs },
                });
              }
              if (now.state.kind === 'ready' && !Equal.equals(now.memory, memory)) {
                return Option.some({ ...now, memory, lastLoadedMemory });
              }
              return Option.none();
            }
            if (event.status === 'sleeping') {
              if (now.state.kind === 'ready' || now.state.kind === 'starting') {
                return Option.some({
                  ...now,
                  memory: null,
                  state: { kind: 'sleeping', ...launchedOf(running.cmd, running.program.handle.pid), since: nowMs },
                });
              }
              return Option.none();
            }
            return Option.none();
          });
        });

        /**
         * Follows `/models/sse` for the lifetime of `running` if the binary supports it. Runs in `running.program.scope`.
         * A non-2xx answer means an older build only until the stream has answered once for this process: after that,
         * it is transient and the watcher reconnects, since only the stream sees a wake-up end (`/health` answers 200
         * during a sleep).
         */
        const watchManaged = (running: Running): Effect.Effect<void> =>
          Effect.gen(function* () {
            const { host, port, https, prefix } = running.cmd;
            const target = { host, port, https, prefix };
            let supported = false;
            /** One connection to the stream: whether to connect again. */
            const round = Effect.gen(function* () {
              const outcome = yield* streamModelsSse(target).pipe(
                Stream.updateService(LlamaHttp, keyed(running.cmd.apiKey)),
                Stream.runForEach((event) =>
                  Effect.andThen(
                    Effect.sync(() => {
                      supported = true;
                    }),
                    applyManagedEvent(running, event),
                  ),
                ),
                Effect.result,
              );
              if (outcome._tag === 'Success' || outcome.failure._tag === 'ModelsSseCut') supported = true;
              else if (outcome.failure._tag === 'ModelsSseUnsupported' && !supported) return false;
              return true;
            }).pipe(
              Effect.catchCauseIf(Predicate.not(Cause.hasInterruptsOnly), (cause) =>
                Effect.as(Effect.logError('following /models/sse of llama-server', cause), true),
              ),
            );
            for (;;) {
              const current = yield* SynchronizedRef.get(held);
              if (!isThis(running)(current) || current.state.kind === 'stopping') return;
              const again = yield* round;
              if (!again) return;
              yield* Effect.sleep(options.healthPoll);
            }
          }).pipe(Effect.provideContext(context));

        /** `idle` or `crashed` becomes `external`: whether it did. */
        const enterExternal = (server: External) =>
          change((now) =>
            Option.isNone(now.proc) && (now.state.kind === 'idle' || now.state.kind === 'crashed')
              ? Option.some({ ...now, state: externalOf(server) })
              : Option.none(),
          );

        /** `external` becomes `idle`, unless another server was seen since `server`. */
        const leaveExternal = (server: Pick<External, 'port' | 'pid'>) =>
          change((now) =>
            isSameExternal(now.state, server) ? Option.some({ ...now, state: { kind: 'idle' } }) : Option.none(),
          );

        /** The port of `cmd` answers already: whose it is. */
        const portTaken = Effect.fnUntraced(function* (cmd: BuiltCommand, { target, isLlama }: Located) {
          if (!isLlama) {
            return PortInUse.make({
              message: `port ${cmd.port} is in use by another service`,
              port: cmd.port,
              by: 'other',
              pid: null,
            });
          }
          const pid = yield* findLlamaServerPid({ port: cmd.port, root: procRoot }).pipe(Effect.map(Option.getOrNull));
          yield* enterExternal({ port: cmd.port, https: target.https, pid });
          return externalError(cmd.port, pid);
        }, Effect.provideContext(context));

        const externalError = (port: number, pid: number | null) =>
          PortInUse.make({
            message: `port in use by an external server (PID ${pid ?? 'unknown'})`,
            port,
            by: 'llama-server',
            pid,
          });

        const doStart = Effect.fnUntraced(function* (cmd: BuiltCommand) {
          const before = yield* SynchronizedRef.get(held);
          if (before.state.kind === 'external') {
            const external = before.state;
            // The external server may have been stopped since it was seen.
            const answers = yield* health(targetOf(external));
            if (Option.isSome(answers)) {
              return yield* externalError(external.port, external.pid);
            }
            yield* leaveExternal(external);
          }
          if (Option.isSome(before.proc)) {
            return yield* ServerAlreadyRunning.make({ message: 'a server is already running' });
          }
          if (onlyUnixSockets(cmd.host)) return yield* launchFailed(cmd, UNIX_SOCKET_MESSAGE);
          const taken = yield* locate({ host: cmd.host, port: cmd.port });
          if (Option.isSome(taken)) {
            const error = yield* portTaken(cmd, taken.value);
            return yield* error;
          }

          yield* SynchronizedRef.update(held, (now) => ({ ...now, last: Option.some(cmd), moeCache: null }));
          if (!(yield* fs.exists(cmd.cwd).pipe(Effect.orElseSucceed(() => false)))) {
            return yield* launchFailed(cmd, `directory not found: ${cmd.cwd}`);
          }
          // Before the model takes the cards: the dry run opens a context on them.
          yield* dryRuns.prepare(cmd).pipe(Effect.raceFirst(Deferred.await(closing)));
          // llama-webui stops: the server would only be started to be stopped.
          if (yield* Deferred.isDone(closing)) return;
          const [binary = '', ...args] = cmd.argv;
          const spawned = yield* followProgram({
            command: ChildProcess.make(binary, args, {
              cwd: cmd.cwd,
              env: { ...cmd.env },
              extendEnv: true,
              stdin: 'ignore',
              forceKillAfter: FORCE_KILL_AFTER,
            }),
            parent: ops,
            name: 'llama-server',
            // The state names the process before its output is read and its exit watched: an exit seen at once
            // still finds it.
            onSpawn: Effect.fnUntraced(function* (program) {
              const { handle } = program;
              livePid = handle.pid;
              const running: Running = { program, cmd };
              yield* Effect.forEach(launchLines(cmd), ring.push, { discard: true });
              const since = yield* Clock.currentTimeMillis;
              yield* change((now) =>
                Option.some({
                  ...now,
                  proc: Option.some(running),
                  memory: null,
                  lastLoadedMemory: null,
                  state: { kind: 'starting', ...launchedOf(cmd, handle.pid), since },
                }),
              );
              yield* watchManaged(running).pipe(Effect.forkIn(program.scope));
              yield* pollStartup(running, since).pipe(Effect.forkIn(program.scope));
            }),
            read: (program) =>
              Effect.all(
                [read({ program, cmd }, program.handle.stdout), read({ program, cmd }, program.handle.stderr)],
                { concurrency: 2, discard: true },
              ),
            onExit: (ended, program) => exited({ program, cmd }, endingOf(ended)),
          }).pipe(Effect.result);
          if (spawned._tag === 'Failure') return yield* launchFailed(cmd, causeMessage(spawned.failure));
        }, Effect.provideContext(context));

        const doStop = Effect.gen(function* () {
          const now = yield* SynchronizedRef.get(held);
          if (Option.isNone(now.proc)) {
            yield* change((h) =>
              h.state.kind === 'crashed' && Option.isNone(h.proc)
                ? Option.some({ ...h, memory: null, lastLoadedMemory: null, state: { kind: 'idle' } })
                : Option.none(),
            );
            return;
          }
          const running = now.proc.value;
          yield* change((h) =>
            isThis(running)(h) &&
            (h.state.kind === 'starting' || h.state.kind === 'ready' || h.state.kind === 'sleeping')
              ? Option.some({
                  ...h,
                  state: { kind: 'stopping', ...launchedOf(running.cmd, running.program.handle.pid) },
                })
              : Option.none(),
          );
          const stopAt = yield* Clock.currentTimeMillis;
          // Done once its exit was handled by the fiber that watches it: the state says so, its scope is closed.
          yield* stopGently({
            program: running.program,
            killTimeout,
            onSigkill: (text) =>
              Metric.update(LlamaMetrics.sigkill, 1).pipe(Effect.andThen(ring.push(`[llama-webui] ${text}`))),
          });
          const endAt = yield* Clock.currentTimeMillis;
          yield* Metric.update(LlamaMetrics.stop, Duration.millis(endAt - stopAt));
        });

        /** Runs `operation` in a fiber of `ops` and waits for it: the caller may go away, the operation runs to its end. */
        const detached = <A, E>(operation: Effect.Effect<A, E>) =>
          Effect.uninterruptibleMask((restore) =>
            operation.pipe(
              Effect.forkIn(ops, { startImmediately: true }),
              Effect.flatMap((fiber) => restore(Fiber.join(fiber))),
            ),
          );

        const setLaunching = (launching: Option.Option<BuiltCommand>) =>
          SynchronizedRef.update(held, (now) => ({ ...now, launching }));

        /** `operation`, which launches `cmd`, if no other one runs, else `OperationInProgress`. */
        const exclusive = <A, E>(cmd: BuiltCommand, operation: Effect.Effect<A, E>) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              if (!(yield* Semaphore.takeIfAvailable(lock, 1))) {
                return yield* OperationInProgress.make({ message: 'operation in progress, try again' });
              }
              yield* setLaunching(Option.some(cmd));
              const fiber = yield* operation.pipe(
                Effect.ensuring(setLaunching(Option.none()).pipe(Effect.andThen(Semaphore.release(lock, 1)))),
                Effect.forkIn(ops),
              );
              return yield* restore(Fiber.join(fiber));
            }),
          );

        const start = Effect.fn('Supervisor.start')(function* (cmd: BuiltCommand) {
          return yield* exclusive(cmd, doStart(cmd));
        });

        const switchTo = Effect.fn('Supervisor.switchTo')(function* (cmd: BuiltCommand) {
          return yield* exclusive(
            cmd,
            doStop.pipe(
              Effect.andThen(doStart(cmd)),
              // No server runs after the stop: the start cannot find one.
              Effect.catchTag('ServerAlreadyRunning', Effect.die),
            ),
          );
        });

        const stop = doStop.pipe(Semaphore.withPermits(lock, 1), detached, Effect.withSpan('Supervisor.stop'));

        const detectExternal = Effect.fn('Supervisor.detectExternal')(function* (port: number) {
          const before = yield* SynchronizedRef.get(held);
          if (Option.isSome(before.proc)) return false;
          const found = yield* locate({ port });
          if (Option.isNone(found) || !found.value.isLlama) return false;
          const pid = yield* findLlamaServerPid({ port, root: procRoot }).pipe(Effect.map(Option.getOrNull));
          return yield* enterExternal({ port, https: found.value.target.https, pid });
        }, Effect.provideContext(context));

        const recheckExternal = Effect.gen(function* () {
          const { state } = yield* SynchronizedRef.get(held);
          if (state.kind !== 'external') return;
          // Alive but silent: a hung server, still watched.
          if (state.pid !== null && (yield* isAlive(state.pid))) return;
          const answers = yield* health(targetOf(state));
          if (Option.isSome(answers) && state.pid === null) return;
          yield* leaveExternal(state);
          // Its process is gone and the port answers: another server took its place, with its own PID.
          if (Option.isSome(answers)) yield* detectExternal(state.port);
        }).pipe(Effect.provideContext(context), Effect.withSpan('Supervisor.recheckExternal'));

        // The end of the layer: after the operation in progress, llama-server is stopped as a stop does.
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(closing, undefined).pipe(
            Effect.andThen(
              Semaphore.withPermits(
                lock,
                1,
              )(
                Effect.gen(function* () {
                  const now = yield* SynchronizedRef.get(held);
                  if (Option.isNone(now.proc)) return;
                  yield* Effect.logInfo('stopping llama-server…');
                  yield* doStop;
                }),
              ),
            ),
          ),
        );

        return Supervisor.of({
          state: SynchronizedRef.get(held).pipe(Effect.map((h) => h.state)),
          lastCommand: SynchronizedRef.get(held).pipe(Effect.map((h) => h.last)),
          launching: SynchronizedRef.get(held).pipe(Effect.map((h) => h.launching)),
          profilesInUse: SynchronizedRef.get(held).pipe(
            Effect.map((h) =>
              Arr.getSomes([
                Option.fromNullOr(activeProfileId(h.state)),
                Option.map(h.launching, (cmd) => cmd.profileId),
              ]),
            ),
          ),
          view: SynchronizedRef.get(held).pipe(Effect.map(viewOf)),
          apiKey: SynchronizedRef.get(held).pipe(
            Effect.flatMap((h) =>
              h.state.kind === 'external'
                ? externalKey
                : h.proc.pipe(
                    Option.map(({ cmd }) => cmd.apiKey),
                    Option.getOrNull,
                    Effect.succeed,
                  ),
            ),
          ),
          changes: PubSub.subscribe(states).pipe(Effect.map(Stream.fromSubscription)),
          memory: SynchronizedRef.get(held).pipe(Effect.map((h) => h.memory)),
          memoryChanges: PubSub.subscribe(memories).pipe(Effect.map(Stream.fromSubscription)),
          start,
          switchTo,
          stop,
          detectExternal,
          recheckExternal,
        });
      }),
    );

  /** SIGKILL 5 s after SIGTERM, `/health` polled every 500 ms during startup, pids read from `/proc`. */
  static readonly layer = Supervisor.layerWith({ killTimeout: '5 seconds', healthPoll: '500 millis' });
}
