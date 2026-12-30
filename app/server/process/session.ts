import { Array as Arr, Clock, Duration, Effect, FileSystem } from 'effect';

/** How often the end of a session is looked for. */
const POLL: Duration.Input = '20 millis';
/** How long a process killed for good may take to be gone. */
const KILL_BOUND = 1000;

/**
 * The live processes of the session `sid`, read from `/proc`. A program the spawner starts leads a session of its own:
 * everything it starts belongs to it, even what moved to another process group, as each compiler Ninja runs does.
 */
export const membersOf = Effect.fn('session.membersOf')(function* (sid: number) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory('/proc').pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const pids = Arr.filter(entries, (entry: string) => /^\d+$/.test(entry));
  const found = yield* Effect.forEach(
    pids,
    (pid) =>
      fs.readFileString(`/proc/${pid}/stat`).pipe(
        Effect.map((stat) => {
          // `<pid> (<name>) <state> <parent> <group> <session> …`: the name may hold spaces and parentheses.
          const [, state, session] = /^.*\) (\S) -?\d+ -?\d+ (\d+) /s.exec(stat) ?? [];
          return state !== 'Z' && Number(session) === sid ? [Number(pid)] : [];
        }),
        // It ended meanwhile.
        Effect.orElseSucceed((): ReadonlyArray<number> => []),
      ),
    { concurrency: 32 },
  );
  return Arr.flatten(found);
});

const signal = (pids: ReadonlyArray<number>, name: 'SIGTERM' | 'SIGKILL') =>
  Effect.forEach(
    pids,
    (pid) => Effect.ignore(Effect.try({ try: () => process.kill(pid, name), catch: () => 'gone' })),
    { discard: true },
  );

/** Waits until the session is empty, `ms` at most; what is left of it. */
const drained = Effect.fnUntraced(function* (sid: number, ms: number) {
  const deadline = (yield* Clock.currentTimeMillis) + ms;
  for (;;) {
    const left = yield* membersOf(sid);
    if (Arr.isReadonlyArrayEmpty(left) || (yield* Clock.currentTimeMillis) >= deadline) return left;
    yield* Effect.sleep(POLL);
  }
});

/**
 * Ends every process of the session `sid`: SIGTERM, which lets a compiler remove the file it was writing, then SIGKILL
 * to what is left after `killTimeout`. Killing the group of a build is not enough: SIGKILL ends Ninja before it can
 * stop its compilers, which would go on alone for minutes.
 */
export const endSession = Effect.fn('session.endSession')(function* (options: {
  readonly sid: number;
  readonly killTimeout: Duration.Input;
}) {
  const { sid } = options;
  const members = yield* membersOf(sid);
  if (Arr.isReadonlyArrayEmpty(members)) return;
  yield* signal(members, 'SIGTERM');
  const stubborn = yield* drained(sid, Duration.toMillis(Duration.fromInputUnsafe(options.killTimeout)));
  if (Arr.isReadonlyArrayEmpty(stubborn)) return;
  yield* signal(stubborn, 'SIGKILL');
  const stuck = yield* drained(sid, KILL_BOUND);
  if (Arr.isReadonlyArrayNonEmpty(stuck))
    yield* Effect.logWarning(`processes ${Arr.join(Arr.map(stuck, String), ', ')} did not end after SIGKILL`);
});
