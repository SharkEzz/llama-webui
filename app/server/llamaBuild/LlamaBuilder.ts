import {
  benchBinary,
  BenchRunning,
  BuildOptionsMissing,
  CmakeFailed,
  type CmakeValues,
  fmtBytes,
  type GitFailed,
  type GitMissing,
  LLAMA_BUILD_LINES,
  type LlamaBuild,
  LlamaBuildInUse,
  type LlamaBuildLine,
  LlamaBuildNotFound,
  LlamaBuildNotRunning,
  type LlamaBuildRecord,
  type LlamaBuildRequest,
  type LlamaBuildRun,
  LlamaBuildRunning,
  type LlamaBuildRunView,
  type LlamaBuildStep,
  LlamaBuildUnusable,
  type LlamaImportedOptions,
  type LlamaOptions,
  type LlamaRepoMissing,
  type LlamaTagNotFound,
  LlamaToolMissing,
  type LlamaVersion,
  type QualityRunning,
  type Settings,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  type Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Metric,
  Option,
  Path,
  Predicate,
  Ref,
  Scope,
  Semaphore,
  String as Str,
  SynchronizedRef,
} from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { which, whichFrom } from '../bench/which.ts';
import { expandHome } from '../config/Home.ts';
import { CpuInfo } from '../hardware/CpuInfo.ts';
import { serverCommand } from '../memory/serverArgs.ts';
import { LlamaBuildMetrics } from '../runtime/Metrics.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import type { BuiltCommand } from '../supervisor/command.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { WsHub } from '../ws/WsHub.ts';
import { buildId, copyArtifacts, listBuilds, outdated, recordOf, removeLeftovers, writeRecord } from './builds.ts';
import {
  askReplies,
  compileArgs,
  configureArgs,
  importedValues,
  parseCache,
  progressOf,
  readOptions,
} from './cmake.ts';
import { LlamaRepo } from './LlamaRepo.ts';
import { answers, runLogged } from './program.ts';
import { readRequirements } from './requirements.ts';

/** What the last run is, and its output. */
interface Live {
  readonly run: LlamaBuildRun | null;
  readonly lines: ReadonlyArray<LlamaBuildLine>;
  /** The number of the next line. */
  readonly next: number;
  /** The number of the first line not published yet. */
  readonly unsent: number;
  /** The progress moved since `run` was published. */
  readonly moved: boolean;
}

interface State {
  /** The work of the run in progress. */
  readonly fiber: Option.Option<Fiber.Fiber<unknown, unknown>>;
  readonly closing: boolean;
  readonly runs: number;
}

/** The programs a build is made with. */
interface Tools {
  readonly cmake: string;
  readonly ninja: boolean;
}

/** What the steps of a run left: a build, which may not run. */
type Made = Pick<LlamaBuildRecord, 'id' | 'error' | 'devicesError'>;

/** A line longer than this is cut: the command Ninja prints for a failed file can be. */
const LINE_LENGTH = 4000;

const notRunning = () => LlamaBuildNotRunning.make({ message: 'No build is running' });
const notFound = () => LlamaBuildNotFound.make({ message: 'Build not found' });

/** Why the options of a version cannot be read. */
type OptionsError =
  | LlamaRepoMissing
  | LlamaTagNotFound
  | LlamaBuildRunning
  | BenchRunning
  | QualityRunning
  | LlamaToolMissing
  | GitMissing
  | GitFailed
  | CmakeFailed;

type Platform = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

/**
 * Compiles llama.cpp from the clone of `LlamaRepo`, one build at a time, and keeps the builds it made under
 * `<root>/builds`. A build runs in a fiber of the layer's scope, holds `ServerLock` from its start to its end (no
 * benchmark meanwhile) and publishes `llama-build-run` and `llama-build-log`. Every build is made in one folder
 * (`<root>/build`), so that the next one compiles only what changed, then copied out of it. Nothing it does changes the
 * `binary` setting but `use`.
 */
export class LlamaBuilder extends Context.Service<
  LlamaBuilder,
  {
    /** The options of the version `to` (a tag, null for the latest): read once per commit, by configuring its sources. */
    readonly options: (to: string | null) => Effect.Effect<LlamaOptions, OptionsError>;
    /** The options of the build in use that differ from the defaults of the version `to`. */
    readonly importOptions: (
      to: string | null,
    ) => Effect.Effect<LlamaImportedOptions, OptionsError | BuildOptionsMissing>;
    /** The run in progress, or the last one, and its output. */
    readonly view: Effect.Effect<LlamaBuildRunView>;
    /** Starts a build in the background. */
    readonly start: (
      request: LlamaBuildRequest,
    ) => Effect.Effect<
      LlamaBuildRun,
      LlamaBuildRunning | BenchRunning | QualityRunning | LlamaRepoMissing | LlamaTagNotFound | LlamaToolMissing
    >;
    /** Stops the run in progress and waits until every process it started is gone. */
    readonly cancel: Effect.Effect<LlamaBuildRun, LlamaBuildNotRunning>;
    /** The builds made, newest first. */
    readonly builds: Effect.Effect<ReadonlyArray<LlamaBuild>>;
    /** Sets the `binary` setting to the llama-server of a build. */
    readonly use: (id: string) => Effect.Effect<Settings, LlamaBuildNotFound | LlamaBuildUnusable>;
    readonly remove: (id: string) => Effect.Effect<void, LlamaBuildNotFound | LlamaBuildInUse | BenchRunning>;
  }
>()('@llama-webui/app/server/llamaBuild/LlamaBuilder') {
  /**
   * `killTimeout`: how long a cancelled build has to end before it is killed; `liveEvery`: how often its progress and
   * its lines are published. Its shutdown step stops the run in progress while the clients are still connected.
   */
  static readonly layerWith = (options: {
    readonly killTimeout: Duration.Input;
    readonly liveEvery: Duration.Input;
  }): Layer.Layer<
    LlamaBuilder,
    never,
    LlamaRepo | SettingsRepo | BenchHardware | CpuInfo | Supervisor | ServerLock | WsHub | Shutdown | Platform
  > =>
    Layer.effect(
      LlamaBuilder,
      Effect.gen(function* () {
        const repo = yield* LlamaRepo;
        const settings = yield* SettingsRepo;
        const hardware = yield* BenchHardware;
        const cpu = yield* CpuInfo;
        const supervisor = yield* Supervisor;
        const lock = yield* ServerLock;
        const hub = yield* WsHub;
        const shutdown = yield* Shutdown;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const scope = yield* Scope.Scope;
        const context = yield* Effect.context<Platform>();
        const { killTimeout, liveEvery } = options;

        const buildDir = paths.join(repo.root, 'build');
        const optionsDir = paths.join(repo.root, 'options');
        const buildsDir = paths.join(repo.root, 'builds');
        yield* removeLeftovers(buildsDir);

        const state = yield* SynchronizedRef.make<State>({ fiber: Option.none(), closing: false, runs: 0 });
        const live = yield* SynchronizedRef.make<Live>({ run: null, lines: [], next: 0, unsent: 0, moved: false });
        /** The sources and the build folders: one step uses them at a time. */
        const tree = yield* Semaphore.make(1);
        /** One read of the options at a time: the next one often finds what it wants read. */
        const reading = yield* Semaphore.make(1);
        /** The options read, by commit. */
        const known = yield* Ref.make<ReadonlyMap<string, LlamaOptions>>(new Map());

        /* The live state of a run */

        /** `l` once what it holds unpublished is sent: its lines, then the run when it moved. */
        const publish = Effect.fnUntraced(function* (l: Live) {
          if (l.run === null) return l;
          const lines = Arr.filter(l.lines, ({ seq }) => seq >= l.unsent);
          if (lines.length > 0) yield* hub.publish({ type: 'llama-build-log', payload: { runId: l.run.id, lines } });
          if (l.moved) yield* hub.publish({ type: 'llama-build-run', payload: l.run });
          return { ...l, unsent: l.next, moved: false };
        });
        const flush = SynchronizedRef.updateEffect(live, publish);
        /** The run changed by `change` and published at once, its lines first. */
        const tell = (change: (run: LlamaBuildRun) => LlamaBuildRun) =>
          SynchronizedRef.updateEffect(live, (l) =>
            l.run === null ? Effect.succeed(l) : publish({ ...l, run: change(l.run), moved: true }),
          );
        const enter = (step: LlamaBuildStep) => tell((run) => ({ ...run, step, progress: null }));

        /** Keeps the lines written; the last progress among them is the run's. */
        const write = (texts: ReadonlyArray<string>) =>
          SynchronizedRef.update(live, (l) => {
            const lines = Arr.map(texts, (text, i): LlamaBuildLine => ({
              seq: l.next + i,
              text: text.length > LINE_LENGTH ? `${Str.slice(0, LINE_LENGTH)(text)}…` : text,
            }));
            const progress =
              l.run?.step === 'compile' ? Arr.last(Arr.getSomes(Arr.map(texts, progressOf))) : Option.none();
            return {
              ...l,
              lines: Arr.takeRight(Arr.appendAll(l.lines, lines), LLAMA_BUILD_LINES),
              next: l.next + lines.length,
              ...(l.run !== null && Option.isSome(progress)
                ? { run: { ...l.run, progress: progress.value }, moved: true }
                : {}),
            };
          });

        /* The programs */

        /** What a build needs, or why this machine cannot make one. */
        const findTools = Effect.gen(function* () {
          const found = yield* readRequirements(repo.root);
          const refuse = (message: string) => Effect.fail(LlamaToolMissing.make({ message }));
          const lacking = Arr.findFirst(found.tools, (tool) => tool.required && tool.status !== 'ok');
          if (Option.isSome(lacking)) {
            const { label, status, version } = lacking.value;
            return yield* refuse(status === 'missing' ? `${label} is not installed` : `${label} ${version} is too old`);
          }
          if (!found.ready) {
            const free = fmtBytes(found.freeBytes ?? 0);
            return yield* refuse(`Not enough disk space: ${free} free, about ${fmtBytes(found.neededBytes)} needed`);
          }
          const byId = (id: string) => Arr.findFirst(found.tools, (tool) => tool.id === id && tool.status === 'ok');
          const cmake = Option.flatMap(byId('cmake'), (tool) => Option.fromNullishOr(tool.path));
          const ready: Tools = { cmake: Option.getOrElse(cmake, () => 'cmake'), ninja: Option.isSome(byId('ninja')) };
          return ready;
        }).pipe(Effect.provideContext(context));

        /** CMake at the lowest priority: llama-server and the desktop go first. */
        const cmake = Effect.fnUntraced(function* (
          { cmake: file }: Tools,
          args: ReadonlyArray<string>,
          onLines: (lines: ReadonlyArray<string>) => Effect.Effect<void>,
        ) {
          const nice = yield* which('nice');
          const program = Option.match(nice, {
            onNone: () => ({ file, args }),
            onSome: (by) => ({ file: by, args: ['-n', '19', file, ...args] }),
          });
          yield* runLogged({ ...program, name: 'cmake', killTimeout, onLines });
        }, Effect.provideContext(context));

        const configure = Effect.fnUntraced(function* (
          tools: Tools,
          dir: string,
          values: CmakeValues,
          onLines: (lines: ReadonlyArray<string>) => Effect.Effect<void>,
        ) {
          yield* Effect.provideContext(askReplies(dir), context);
          yield* cmake(tools, configureArgs({ source: repo.source, dir, ninja: tools.ninja, values }), onLines);
        });

        /* The builds on the disk */

        const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => file));
        /** The file of the `binary` setting, its links followed; none when it is not found. */
        const inUse = Effect.gen(function* () {
          const { binary } = yield* settings.get;
          const file = yield* Effect.flatMap(expandHome(binary), which);
          return yield* file.pipe(Option.map(real), Effect.transposeOption);
        }).pipe(Effect.provideContext(context));
        const programOf = Effect.fnUntraced(function* ({ argv, cwd }: BuiltCommand) {
          const file = yield* whichFrom({ cwd, name: serverCommand(argv).binary });
          return yield* file.pipe(Option.map(real), Effect.transposeOption);
        });
        /**
         * The programs of the llama-server that runs, ours or not, and of the one being launched: two during a switch,
         * whose first server is still stopping.
         */
        const inRun = Effect.gen(function* () {
          const now = yield* supervisor.state;
          const launching = yield* supervisor.launching;
          const last = yield* supervisor.lastCommand;
          const external =
            now.kind === 'external' && now.pid !== null
              ? yield* Effect.option(fs.readLink(`/proc/${now.pid}/exe`))
              : Option.none<string>();
          const ours = now.kind === 'idle' || now.kind === 'crashed' || now.kind === 'external' ? Option.none() : last;
          const programs = yield* Effect.forEach(Arr.getSomes([ours, launching]), programOf);
          return Arr.getSomes([external, ...programs]);
        }).pipe(Effect.provideContext(context));

        const builds = Effect.gen(function* () {
          const records = yield* Effect.provideContext(listBuilds(buildsDir), context);
          const [used, run] = yield* Effect.all([inUse, inRun]);
          return yield* Effect.forEach(
            records,
            Effect.fnUntraced(function* (record) {
              const binary = paths.join(buildsDir, record.id, 'bin', 'llama-server');
              const file = yield* real(binary);
              const build: LlamaBuild = {
                ...record,
                binary,
                active: Option.contains(used, file),
                running: Arr.contains(run, file),
              };
              return build;
            }),
          );
        }).pipe(Effect.withSpan('LlamaBuilder.builds'));

        const find = Effect.fnUntraced(function* (id: string) {
          const all = yield* builds;
          return yield* Effect.fromOption(Arr.findFirst(all, (build) => build.id === id)).pipe(
            Effect.mapError(notFound),
          );
        });

        const erase = (id: string) =>
          Effect.orDie(fs.remove(paths.join(buildsDir, id), { recursive: true, force: true }));

        const use = Effect.fn('LlamaBuilder.use')(function* (id: string) {
          const { binary, error } = yield* find(id);
          if (error !== null) return yield* LlamaBuildUnusable.make({ message: `This build does not run: ${error}` });
          return yield* Effect.orDie(settings.patch({ binary }));
        });

        const remove = Effect.fn('LlamaBuilder.remove')(function* (id: string) {
          const removed = yield* lock.outsideBench(
            Effect.gen(function* () {
              const build = yield* find(id);
              if (build.active) return yield* LlamaBuildInUse.make({ message: 'This build is the one in use' });
              if (build.running) return yield* LlamaBuildInUse.make({ message: 'llama-server runs this build' });
              yield* erase(id);
            }),
          );
          if (Option.isNone(removed)) return yield* BenchRunning.make({ message: 'A benchmark is running' });
        });

        /** Deletes the builds past the ones kept. */
        const prune = Effect.gen(function* () {
          const all = yield* builds;
          const used = new Set(Arr.flatMap(all, (build) => (build.active || build.running ? [build.id] : [])));
          yield* Effect.forEach(outdated((id) => used.has(id))(all), erase, { discard: true });
        });

        /* The options */

        const optionsOf = Effect.fn('LlamaBuilder.options')(function* (to: string | null) {
          const version = yield* repo.version(to);
          const kept = known.pipe(
            Ref.get,
            Effect.map((all) => Option.fromNullishOr(all.get(version.id))),
          );
          const before = yield* kept;
          if (Option.isSome(before)) return before.value;
          const ready = yield* findTools;
          const read = Effect.gen(function* () {
            yield* repo.checkout(version.id);
            const found = yield* configure(ready, optionsDir, {}, () => Effect.void).pipe(
              Effect.andThen(Effect.provideContext(readOptions(optionsDir), context)),
              Effect.mapError(({ message }) => CmakeFailed.make({ message })),
              Effect.ensuring(Effect.ignore(fs.remove(optionsDir, { recursive: true, force: true }))),
            );
            const reply: LlamaOptions = { version, options: found };
            yield* Ref.update(known, (all) => new Map(all).set(version.id, reply));
            return reply;
          }).pipe(Semaphore.withPermits(tree, 1));
          return yield* Effect.gen(function* () {
            // Another page may have asked for them meanwhile.
            const meanwhile = yield* kept;
            if (Option.isSome(meanwhile)) return meanwhile.value;
            return yield* Effect.acquireUseRelease(
              lock.takeForOptions,
              () => read,
              () => lock.releaseOptions,
            );
          }).pipe(Semaphore.withPermits(reading, 1));
        });

        const importOptions = Effect.fn('LlamaBuilder.importOptions')(function* (to: string | null) {
          const { options: defaults } = yield* optionsOf(to);
          const all = yield* builds;
          const made = Arr.findFirst(all, ({ active }) => active);
          if (Option.isSome(made)) {
            const reply: LlamaImportedOptions = {
              values: made.value.values,
              path: recordOf(paths.join(buildsDir, made.value.id)),
            };
            return reply;
          }
          const missing = (message: string) => Effect.fail(BuildOptionsMissing.make({ message }));
          const binary = yield* inUse;
          if (Option.isNone(binary)) return yield* missing('The llama-server in use is not found');
          // `<build folder>/bin/llama-server`
          const file = paths.join(paths.dirname(paths.dirname(binary.value)), 'CMakeCache.txt');
          const text = yield* Effect.option(fs.readFileString(file));
          if (Option.isNone(text)) return yield* missing(`The build in use has no ${file}`);
          const reply: LlamaImportedOptions = {
            values: importedValues({ cache: parseCache(text.value), options: defaults }),
            path: file,
          };
          return reply;
        });

        /* The build */

        /** Copies the build out of the build folder, checks that it runs, and adds it to the list. */
        const install = Effect.fnUntraced(function* (run: LlamaBuildRun) {
          yield* enter('install');
          const at = yield* Clock.currentTimeMillis;
          const id = buildId({ number: run.version.number, at });
          const folder = paths.join(buildsDir, `.${id}`);
          yield* write([`[llama-webui] copying the build to ${paths.join(buildsDir, id)}`]);
          yield* fs.makeDirectory(buildsDir, { recursive: true });
          return yield* Effect.gen(function* () {
            const sizeBytes = yield* copyArtifacts({ from: buildDir, to: folder });
            yield* enter('check');
            const server = paths.join(folder, 'bin', 'llama-server');
            const check = Effect.gen(function* () {
              for (const arg of ['--version', '--help']) {
                yield* write([`$ llama-server ${arg}`]);
                yield* answers({ file: server, name: 'llama-server', arg });
              }
              yield* write(['$ llama-bench --list-devices']);
              const { error: devicesError } = yield* hardware.devices(benchBinary(server));
              if (devicesError === null) return { error: null };
              // Only told: the listing of a good build can crash while a llama-server holds the cards (#15).
              yield* write([`[llama-webui] the devices could not be listed: ${devicesError}`]);
              return { error: null, devicesError };
            });
            const checked = yield* check.pipe(Effect.catch(({ message }) => Effect.succeed({ error: message })));
            const record: LlamaBuildRecord = {
              id,
              version: run.version,
              values: run.values,
              at,
              durationMs: at - run.startedAt,
              sizeBytes,
              ...checked,
            };
            yield* writeRecord({ folder, record });
            // Its folder takes its name last: a build cut short is not one of the list.
            yield* fs.rename(folder, paths.join(buildsDir, id));
            yield* prune;
            const made: Made = { id, ...checked };
            return made;
          }).pipe(Effect.ensuring(Effect.ignore(fs.remove(folder, { recursive: true, force: true }))));
        }, Effect.provideContext(context));

        /** The work of a run, alone on the sources and the build folder. */
        const work = Effect.fnUntraced(
          function* (run: LlamaBuildRun, tools: Tools) {
            yield* flush.pipe(Effect.delay(liveEvery), Effect.forever, Effect.forkScoped);
            yield* write([`[llama-webui] sources of b${run.version.number} (${run.version.id})`]);
            yield* repo.checkout(run.version.id);
            yield* enter('configure');
            yield* configure(tools, buildDir, run.values, write);
            yield* enter('compile');
            yield* cmake(tools, compileArgs({ dir: buildDir, jobs: run.jobs }), write);
            return yield* install(run);
          },
          Effect.scoped,
          Semaphore.withPermits(tree, 1),
        );

        /** The end of a run, however its work ended: the lock given back, then its result published. */
        const end = Effect.fnUntraced(function* (exit: Exit.Exit<Made, { readonly message: string }>) {
          const finishedAt = yield* Clock.currentTimeMillis;
          const result = yield* Exit.match(exit, {
            onSuccess: ({ id, ...checked }) =>
              Effect.succeed({
                status: checked.error === null ? ('done' as const) : ('failed' as const),
                ...checked,
                buildId: id,
              }),
            onFailure: Effect.fnUntraced(function* (cause) {
              if (Cause.hasInterruptsOnly(cause)) return { status: 'cancelled' as const, error: null, buildId: null };
              const failure = Cause.squash(cause);
              if (Cause.hasDies(cause)) yield* Effect.logError('a build of llama.cpp stopped on a defect', cause);
              const error = Predicate.isError(failure) ? failure.message : String(failure);
              return { status: 'failed' as const, error, buildId: null };
            }),
          });
          yield* LlamaBuildMetrics.runs.pipe(Metric.withAttributes({ status: result.status }), Metric.update(1));
          yield* SynchronizedRef.update(state, (s) => ({ ...s, fiber: Option.none() }));
          yield* lock.releaseBuild;
          yield* tell((run) => ({ ...run, ...result, finishedAt }));
        });

        /** The last step of a start, the lock held: the run published and its work forked in the layer's scope. */
        const launch = (request: LlamaBuildRequest, version: LlamaVersion, tools: Tools) =>
          SynchronizedRef.modifyEffect(state, (s): Effect.Effect<readonly [LlamaBuildRun, State], LlamaBuildRunning> =>
            s.closing
              ? Effect.fail(LlamaBuildRunning.make({ message: 'llama-webui is stopping' }))
              : Effect.gen(function* () {
                  const { logicalThreads } = yield* cpu.read;
                  const id = s.runs + 1;
                  const run: LlamaBuildRun = {
                    id,
                    version,
                    values: request.values,
                    jobs: request.jobs ?? Math.max(1, logicalThreads - 1),
                    status: 'running',
                    step: 'source',
                    progress: null,
                    startedAt: yield* Clock.currentTimeMillis,
                    finishedAt: null,
                    error: null,
                    buildId: null,
                  };
                  yield* SynchronizedRef.set(live, { run, lines: [], next: 0, unsent: 0, moved: true });
                  yield* flush;
                  // Forked uninterruptible, its `end` attached before the work can be interrupted: a cancel right after
                  // the start gives the lock back too. A span of its own: the run outlives its request.
                  const fiber = yield* work(run, tools).pipe(
                    Effect.withSpan('LlamaBuilder.run', { root: true, attributes: { runId: id } }),
                    Effect.interruptible,
                    Effect.onExit(end),
                    Effect.forkIn(scope, { uninterruptible: true }),
                  );
                  return [run, { ...s, runs: id, fiber: Option.some(fiber) }] as const;
                }),
          );

        const start = Effect.fn('LlamaBuilder.start')((request: LlamaBuildRequest) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* lock.takeForBuild;
              return yield* Effect.gen(function* () {
                const version = yield* restore(repo.version(request.to));
                const ready = yield* restore(findTools);
                return yield* launch(request, version, ready);
              }).pipe(Effect.onError(() => lock.releaseBuild));
            }),
          ),
        );

        const view = live.pipe(
          SynchronizedRef.get,
          Effect.map(({ run, lines }) => ({ run, lines })),
        );

        const cancel = Effect.gen(function* () {
          const { fiber } = yield* SynchronizedRef.get(state);
          if (Option.isNone(fiber)) return yield* notRunning();
          // Sent whatever happens to the caller; only the wait for its end stops with it.
          const stopping = yield* fiber.value.pipe(Fiber.interrupt, Effect.forkIn(scope));
          yield* Fiber.join(stopping);
          const { run } = yield* view;
          return run ?? (yield* notRunning());
        }).pipe(Effect.withSpan('LlamaBuilder.cancel'));

        // While the clients are still connected: the run in progress is stopped, its compilers with it.
        yield* shutdown.before(
          Effect.gen(function* () {
            const { fiber } = yield* SynchronizedRef.updateAndGet(state, (s) => ({ ...s, closing: true }));
            if (Option.isNone(fiber)) return;
            yield* Fiber.interrupt(fiber.value).pipe(Effect.interruptible, Effect.timeout('2 seconds'), Effect.ignore);
          }).pipe(Effect.withSpan('LlamaBuilder.shutdown')),
        );

        return LlamaBuilder.of({
          options: optionsOf,
          importOptions,
          view,
          start,
          cancel,
          builds,
          use,
          remove,
        });
      }),
    );

  /** The app's: 3 s to end once cancelled, its progress every 250 ms. */
  static readonly layer = LlamaBuilder.layerWith({ killTimeout: '3 seconds', liveEvery: '250 millis' });
}
