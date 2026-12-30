import {
  GitFailed,
  type GitMissing,
  LLAMA_CPP_URL,
  type LlamaBuildStatus,
  LlamaBuildUnknown,
  type LlamaCommits,
  LlamaRepoMissing,
  LlamaTagNotFound,
  type LlamaVersion,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Scope,
  Semaphore,
  String as Str,
} from 'effect';
import type { ChildProcessSpawner } from 'effect/process';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { AppConfig } from '../config/AppConfig.ts';
import { isTestOffline } from '../http/proxyEnv.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { git } from './git.ts';
import { LOG_ARGS, parseLog } from './gitLog.ts';

/** How long a check is good for, and how long a failed one waits before the page's next look asks again. */
const FRESH: Duration.Input = '6 hours';
const FAILED: Duration.Input = '5 minutes';

const CLONE_TIMEOUT: Duration.Input = '30 minutes';
const FETCH_TIMEOUT: Duration.Input = '5 minutes';
const READ_TIMEOUT: Duration.Input = '15 seconds';
const CHECKOUT_TIMEOUT: Duration.Input = '15 minutes';

/** How many commits a list holds: over two months of llama.cpp. */
export const COMMITS_LIMIT = 2000;
/** How many tags a search gives. */
export const TAGS_LIMIT = 50;

const BRANCH = 'master';
const LATEST = `refs/remotes/origin/${BRANCH}`;

/** Options of the clone: no upkeep started behind a fetch, a log without signatures whatever the user's own options. */
const CONFIG = ['gc.auto=0', 'maintenance.auto=false', 'log.showSignature=false'];

/** The commit of a build as `BenchHardware.build` writes it: `b13811 (533fce6b4)`. */
const commitOf = (build: string): Option.Option<string> =>
  Option.fromNullishOr(/\(([0-9a-f]{7,40})\)$/.exec(build)?.[1]);

interface Work {
  readonly busy: LlamaBuildStatus['busy'];
  /** The last check that failed. */
  readonly failed: Option.Option<{ readonly at: number; readonly message: string }>;
}

/**
 * The clone of llama.cpp in the data folder (`llama.cpp/repo`), which only this service writes to: its history without
 * the contents of its files (`--filter=blob:none`, about a tenth of a full clone, with every commit: the build number
 * is a count of them). It is made when a person asks for it, never before: nothing is asked of GitHub until then.
 */
export class LlamaRepo extends Context.Service<
  LlamaRepo,
  {
    /** The folder llama.cpp is kept in: the clone, and what `LlamaBuilder` makes from it. */
    readonly root: string;
    /** The folder of the clone: the sources of the version last checked out. */
    readonly source: string;
    /** The build of the `binary` setting against the clone, without a request. */
    readonly status: Effect.Effect<LlamaBuildStatus>;
    /** Clones llama.cpp, unless it is there. It goes on when the caller leaves; a clone cut short leaves nothing. */
    readonly clone: Effect.Effect<LlamaBuildStatus, GitMissing | GitFailed>;
    /**
     * Fetches the new commits and tags: with `force`, always; else when the `checkLlamaUpdates` setting is on and the
     * last check is over 6 h old (a failed one, 5 min). A failure is in the `error` of the status.
     */
    readonly check: (force: boolean) => Effect.Effect<LlamaBuildStatus>;
    /** The commits between the build in use and `to`, a tag, else the latest commit. */
    readonly commits: (
      to: string | undefined,
    ) => Effect.Effect<LlamaCommits, LlamaRepoMissing | LlamaBuildUnknown | LlamaTagNotFound>;
    /** The tags whose number starts with `digits`, newest first. */
    readonly tags: (
      digits: string,
    ) => Effect.Effect<ReadonlyArray<Pick<LlamaVersion, 'id' | 'tag' | 'at'>>, LlamaRepoMissing>;
    /** The commit of the tag `to`, else the latest one the clone knows. */
    readonly version: (to: string | null) => Effect.Effect<LlamaVersion, LlamaRepoMissing | LlamaTagNotFound>;
    /**
     * Writes the sources of the commit `id` in `source`, what they lack fetched from GitHub. It stops with its caller:
     * the next one starts over.
     */
    readonly checkout: (id: string) => Effect.Effect<void, GitMissing | GitFailed>;
  }
>()('@llama-webui/app/server/llamaBuild/LlamaRepo') {
  static readonly layerWith = (options: {
    readonly root: string;
    readonly url: string;
    /** Off, a clone and a fetch fail before git runs. */
    readonly online: boolean;
    readonly fresh: Duration.Input;
    readonly failed: Duration.Input;
  }): Layer.Layer<
    LlamaRepo,
    never,
    SettingsRepo | BenchHardware | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > =>
    Layer.effect(
      LlamaRepo,
      Effect.gen(function* () {
        const settings = yield* SettingsRepo;
        const hardware = yield* BenchHardware;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const scope = yield* Scope.Scope;
        const context = yield* Effect.context<
          FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
        >();
        const { root, url, online } = options;
        const dir = paths.join(root, 'repo');
        /** Its modification time is when GitHub last answered: it outlives a restart. */
        const stamp = paths.join(dir, '.git', 'llama-webui-checked');
        const freshMs = Duration.toMillis(Duration.fromInputUnsafe(options.fresh));
        const failedMs = Duration.toMillis(Duration.fromInputUnsafe(options.failed));

        const work = yield* Ref.make<Work>({ busy: null, failed: Option.none() });
        /** One clone or fetch at a time: a second page that asks finds what the first one brought. */
        const network = yield* Semaphore.make(1);

        const run = (args: ReadonlyArray<string>, timeout: Duration.Input, fetches = false) =>
          Effect.provideContext(git({ args, timeout, fetches }), context);
        /** A read of the clone. */
        const read = (...args: ReadonlyArray<string>) => run(['-C', dir, ...args], READ_TIMEOUT);
        const remote = (args: ReadonlyArray<string>, timeout: Duration.Input) =>
          online ? run(args, timeout) : Effect.fail(GitFailed.make({ message: 'GitHub unreachable: offline' }));

        /** The stamp is written last: a clone without it was cut short. */
        const checkedAt = fs.stat(stamp).pipe(
          Effect.option,
          Effect.map((info) => Option.flatMap(info, (i) => i.mtime).pipe(Option.map((date) => date.getTime()))),
        );
        const cloned = fs.exists(stamp).pipe(Effect.orElseSucceed(() => false));
        const needClone = Effect.filterOrFail(
          cloned,
          (there) => there,
          () => LlamaRepoMissing.make({ message: 'llama.cpp is not downloaded yet' }),
        );

        const count = (range: string) =>
          read('rev-list', '--count', range).pipe(Effect.map((out) => Number(Str.trim(out))));

        /** The commit `rev` names; none when the clone does not have it. */
        const versionOf = Effect.fnUntraced(
          function* (rev: string) {
            const [log, number] = yield* Effect.all([read('log', '-1', ...LOG_ARGS, rev, '--'), count(rev)], {
              concurrency: 2,
            });
            return Option.map(Arr.head(parseLog(log)), ({ id, title, at, tag }): LlamaVersion => ({
              id,
              number,
              tag,
              title,
              at,
            }));
          },
          Effect.orElseSucceed(() => Option.none<LlamaVersion>()),
        );

        const build = Effect.gen(function* () {
          const { binary } = yield* settings.get;
          return { binary, build: yield* hardware.build(binary) };
        });

        /** The commit of the build in use. */
        const currentOf = (named: string | null) =>
          Option.fromNullishOr(named).pipe(
            Option.flatMap(commitOf),
            Option.match({ onNone: () => Effect.succeedNone, onSome: versionOf }),
          );

        const status = Effect.gen(function* () {
          const inUse = yield* build;
          const there = yield* cloned;
          const { busy, failed } = yield* Ref.get(work);
          const base = {
            ...inUse,
            path: dir,
            cloned: there,
            busy,
            error: failed.pipe(
              Option.map(({ message }) => message),
              Option.getOrNull,
            ),
          };
          if (!there) {
            const absent: LlamaBuildStatus = { ...base, current: null, latest: null, behind: null, checkedAt: null };
            return absent;
          }
          const [current, latest] = yield* Effect.all([currentOf(inUse.build), versionOf(LATEST)], { concurrency: 2 });
          const behind = Option.isNone(current)
            ? Option.none<number>()
            : yield* Effect.option(count(`${current.value.id}..${LATEST}`));
          const answeredAt = yield* checkedAt;
          const reply: LlamaBuildStatus = {
            ...base,
            current: Option.getOrNull(current),
            latest: Option.getOrNull(latest),
            behind: Option.getOrNull(behind),
            checkedAt: Option.getOrNull(answeredAt),
          };
          return reply;
        }).pipe(Effect.withSpan('LlamaRepo.status'));

        /** `step` alone on the network, in the layer's scope: it goes on when its caller leaves. */
        const onNetwork = <A, E>(step: Effect.Effect<A, E>): Effect.Effect<A, E> =>
          Effect.uninterruptibleMask((restore) =>
            step.pipe(
              Effect.ensuring(Ref.update(work, (now) => ({ ...now, busy: null }))),
              Semaphore.withPermits(network, 1),
              Effect.interruptible,
              Effect.forkIn(scope),
              Effect.flatMap((fiber) => restore(Fiber.join(fiber))),
            ),
          );

        const answered = Effect.andThen(
          Effect.orDie(fs.writeFileString(stamp, '')),
          Ref.update(work, (now) => ({ ...now, failed: Option.none() })),
        );

        const download = Effect.gen(function* () {
          if (yield* cloned) return;
          yield* Ref.update(work, (now) => ({ ...now, busy: 'clone' as const }));
          // What a clone cut short by a kill left: only this service writes there.
          yield* Effect.orDie(fs.remove(dir, { recursive: true, force: true }));
          yield* Effect.orDie(fs.makeDirectory(root, { recursive: true }));
          const config = Arr.flatMap(CONFIG, (option) => ['--config', option]);
          const shape = ['--filter=blob:none', '--no-checkout', '--single-branch', '--branch', BRANCH];
          yield* remote(['clone', '--quiet', ...shape, ...config, url, dir], CLONE_TIMEOUT);
          yield* answered;
        });
        const clone = download.pipe(onNetwork, Effect.andThen(status), Effect.withSpan('LlamaRepo.clone'));

        const passed = (at: Option.Option<number>, ms: number, now: number) =>
          Option.match(at, { onNone: () => true, onSome: (last) => now - last >= ms });

        /** Whether the last answer and the last failure are old enough to ask again without being told to. */
        const due = Effect.gen(function* () {
          const { checkLlamaUpdates } = yield* settings.get;
          if (!checkLlamaUpdates) return false;
          const now = yield* Clock.currentTimeMillis;
          const { failed } = yield* Ref.get(work);
          const answeredAt = yield* checkedAt;
          return (
            passed(answeredAt, freshMs, now) &&
            passed(
              Option.map(failed, ({ at }) => at),
              failedMs,
              now,
            )
          );
        });

        const fetchNew = Effect.fnUntraced(function* (force: boolean) {
          if (!(yield* cloned)) return;
          if (!force && !(yield* due)) return;
          yield* Ref.update(work, (now) => ({ ...now, busy: 'fetch' as const }));
          yield* remote(['-C', dir, 'fetch', '--quiet', 'origin'], FETCH_TIMEOUT).pipe(
            Effect.andThen(answered),
            Effect.catch(({ message }) =>
              Effect.flatMap(Clock.currentTimeMillis, (at) =>
                Ref.update(work, (now) => ({ ...now, failed: Option.some({ at, message }) })),
              ),
            ),
          );
        });
        const check = Effect.fn('LlamaRepo.check')(function* (force: boolean) {
          yield* onNetwork(fetchNew(force));
          return yield* status;
        });

        const version = Effect.fn('LlamaRepo.version')(function* (to: string | null) {
          yield* needClone;
          return yield* Effect.flatMap(versionOf(to === null ? LATEST : `refs/tags/${to}`), Effect.fromOption).pipe(
            Effect.mapError(() => LlamaTagNotFound.make({ message: `No tag ${to ?? BRANCH} in llama.cpp` })),
          );
        });

        const checkout = Effect.fn('LlamaRepo.checkout')(
          function* (id: string) {
            // Left by a git that was killed; no other one writes there while the permit is held.
            yield* Effect.orDie(fs.remove(paths.join(dir, '.git', 'index.lock'), { force: true }));
            yield* run(['-C', dir, 'checkout', '--quiet', '--force', '--detach', id], CHECKOUT_TIMEOUT, online);
          },
          Semaphore.withPermits(network, 1),
        );

        const commits = Effect.fn('LlamaRepo.commits')(function* (to: string | undefined) {
          yield* needClone;
          const { build: named } = yield* build;
          const from = yield* Effect.flatMap(currentOf(named), Effect.fromOption).pipe(
            Effect.mapError(() =>
              LlamaBuildUnknown.make({
                message:
                  named === null
                    ? 'The build of the llama-server in use cannot be read'
                    : `${named} is not a commit of ${LLAMA_CPP_URL}`,
              }),
            ),
          );
          const target = yield* version(to ?? null);
          const older =
            from.id !== target.id && (yield* Effect.isSuccess(read('merge-base', '--is-ancestor', target.id, from.id)));
          const range = older ? `${target.id}..${from.id}` : `${from.id}..${target.id}`;
          const [log, total] = yield* Effect.all(
            [read('log', `--max-count=${COMMITS_LIMIT}`, ...LOG_ARGS, range, '--'), count(range)],
            { concurrency: 2 },
          ).pipe(Effect.orDie);
          const reply: LlamaCommits = { from, to: target, older, commits: parseLog(log), total };
          return reply;
        });

        const tags = Effect.fn('LlamaRepo.tags')(function* (digits: string) {
          yield* needClone;
          const out = yield* read(
            'for-each-ref',
            `--count=${TAGS_LIMIT}`,
            '--sort=-version:refname',
            '--format=%(refname:strip=2) %(objectname) %(creatordate:unix)',
            `refs/tags/b${digits === '' ? '[0-9]' : digits}*`,
          ).pipe(Effect.orDie);
          return Arr.flatMap(Str.split(out, '\n'), (line) => {
            const found = /^(b\d{1,9}) ([0-9a-f]+) (\d+)$/.exec(line);
            const [, tag, id, seconds] = found ?? [];
            return tag === undefined || id === undefined ? [] : [{ tag, id, at: Number(seconds) * 1000 }];
          });
        });

        return LlamaRepo.of({ root, source: dir, status, clone, check, commits, tags, version, checkout });
      }),
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const { dataDir } = yield* AppConfig;
      const paths = yield* Path.Path;
      const offline = yield* isTestOffline;
      const root = paths.resolve(dataDir, 'llama.cpp');
      return LlamaRepo.layerWith({ root, url: LLAMA_CPP_URL, online: !offline, fresh: FRESH, failed: FAILED });
    }),
  );
}
