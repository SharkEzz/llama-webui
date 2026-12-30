import {
  acceptsFlag,
  benchBinary,
  type CompatCheck,
  type CompatGroup,
  type CompatReport,
  compatReport,
  type FlagCatalog,
  flagOf,
  LISTED_VALUES,
  PARAM_FLAGS,
  parseBenchHelp,
  parsePrometheus,
  type Profile,
  reservedFlag,
  sameBuild,
  ServerProps,
  type ServerState,
  unknownFlags,
  valuesOf,
} from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Result, Schema, String as Str } from 'effect';
import type { HttpClientResponse } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { which } from '../bench/which.ts';
import { AppInfo } from '../config/AppInfo.ts';
import { expandHome, homeDir } from '../config/Home.ts';
import { Flags } from '../flags/Flags.ts';
import { keyed, LlamaHttp } from '../llama/LlamaHttp.ts';
import { baseUrlOf, readProps, targetOf } from '../llama/probes.ts';
import { boundedText } from '../process/bounded.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { resolveBinary } from '../tuning/sysinfo.ts';

/** The flags llama-webui passes to llama-server itself (`buildCommand` of `supervisor/command.ts`). */
export const SERVER_FLAGS: ReadonlyArray<string> = [
  '-m',
  '-mm',
  '-md',
  '--spec-type',
  '-lv',
  '--host',
  '--port',
  '--metrics',
  '--slots',
  '--props',
];

/** The flags of a llama-bench run (`runCommand` of `bench/execute.ts`) and of its device listing (`BenchHardware`). */
export const BENCH_FLAGS: ReadonlyArray<string> = ['-m', '-o', '--progress', '-r', '-p', '-n', '--list-devices'];

/** The shared parameters and the server-only flags Tuning adds to them (`serverArgs` of `tuning/estimate.ts`). */
export const SERVER_PARAM_FLAGS: ReadonlyArray<string> = [...PARAM_FLAGS, '-c', '--fit', '--load-mode', '--numa'];

/** The fields of `/props` the app reads, by their path. */
const PROPS_FIELDS: ReadonlyArray<readonly [string, (props: ServerProps) => unknown]> = [
  ['build_info', (props) => props.build_info],
  ['model_path', (props) => props.model_path],
  ['total_slots', (props) => props.total_slots],
  ['default_generation_settings.n_ctx', (props) => props.default_generation_settings?.n_ctx],
];

/** How long one request to llama-server may take. */
const PROBE_TIMEOUT = '2 seconds';
/** How long `llama-bench --help` may run, and how much it may print. */
const HELP_TIMEOUT = '5 seconds';
const MAX_HELP = 1024 * 1024;

/** A check before its outcome. */
interface Check {
  readonly id: string;
  readonly group: CompatGroup;
  readonly label: string;
}

const define = (group: CompatGroup, id: string, label: string): Check => ({ id: `${group}.${id}`, group, label });

const BINARY = {
  found: define('binary', 'found', 'llama-server is found'),
  version: define('binary', 'version', 'llama-server --version is read'),
  help: define('binary', 'help', 'llama-server --help lists its flags'),
  managed: define('binary', 'flags.managed', 'llama-server has the flags llama-webui passes'),
  params: define('binary', 'flags.params', 'llama-server has the flags of Benchmark and Tuning'),
  values: define('binary', 'flags.values', 'Benchmark and Tuning offer the values of this llama-server'),
  profiles: define('binary', 'flags.profiles', 'llama-server has the flags of the profiles'),
};
const BENCH = {
  found: define('bench', 'found', 'llama-bench is found next to llama-server'),
  devices: define('bench', 'devices', 'llama-bench lists its devices'),
  help: define('bench', 'help', 'llama-bench --help lists its flags'),
  run: define('bench', 'flags.run', 'llama-bench has the flags of a run'),
  params: define('bench', 'flags.params', 'llama-bench has the flags of Benchmark and Tuning'),
};
const SERVER = {
  health: define('server', 'health', '/health answers'),
  metrics: define('server', 'metrics', '/metrics gives llama.cpp metrics'),
  props: define('server', 'props', '/props is read'),
  fields: define('server', 'props.fields', '/props has the fields llama-webui reads'),
  build: define('server', 'build', 'llama-server runs the build of the binary setting'),
  slots: define('server', 'slots', '/slots lists the slots'),
};
/** Every check of the running llama-server, in the order they run. */
const SERVER_CHECKS: ReadonlyArray<Check> = [
  SERVER.health,
  SERVER.metrics,
  SERVER.props,
  SERVER.fields,
  SERVER.build,
  SERVER.slots,
];

const pass = (check: Check, detail: string | null = null): CompatCheck => ({ ...check, status: 'pass', detail });
const fail = (check: Check, detail: string): CompatCheck => ({ ...check, status: 'fail', detail });
const skipped = (check: Check, detail: string): CompatCheck => ({ ...check, status: 'skipped', detail });
const allSkipped = (checks: ReadonlyArray<Check>, detail: string) => Arr.map(checks, (c) => skipped(c, detail));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `flags` are all `known`, or the check fails naming the ones that are missing. */
const hasFlags = (check: Check, flags: ReadonlyArray<string>, known: (flag: string) => boolean): CompatCheck => {
  const missing = Arr.filter(flags, (flag) => !known(flag));
  return Arr.isReadonlyArrayNonEmpty(missing)
    ? fail(check, `missing: ${Arr.join(missing, ', ')}`)
    : pass(check, plural(flags.length, 'flag'));
};

/**
 * The values `--help` lists for the flags of `LISTED_VALUES` are those llama-webui knows, or the check fails naming the
 * new ones, which llama-webui has yet to offer, and the ones it offers and the build does not take. A flag whose values
 * are not listed is left out.
 */
const listedValues = (catalog: FlagCatalog): CompatCheck => {
  const read = Arr.filterMap(LISTED_VALUES, ([flag, known]) => {
    const listed = Option.match(Option.fromUndefinedOr(flagOf(catalog, flag)), { onNone: () => [], onSome: valuesOf });
    return Arr.isArrayNonEmpty(listed) ? Result.succeed({ flag, known, listed }) : Result.failVoid;
  });
  if (!Arr.isArrayNonEmpty(read)) return skipped(BINARY.values, 'llama-server --help lists no value');
  const named = (values: (of: (typeof read)[number]) => ReadonlyArray<string>) =>
    Arr.join(
      Arr.flatMap(read, (of) => {
        const found = values(of);
        return Arr.isReadonlyArrayNonEmpty(found) ? [`${of.flag} ${Arr.join(found, ', ')}`] : [];
      }),
      '; ',
    );
  const added = named(({ known, listed }) => Arr.difference(listed, known));
  const lost = named(({ known, listed }) => Arr.difference(known, listed));
  const problems = [
    ...(Str.isNonEmpty(added) ? [`not offered by llama-webui: ${added}`] : []),
    ...(Str.isNonEmpty(lost) ? [`missing: ${lost}`] : []),
  ];
  return Arr.isArrayNonEmpty(problems)
    ? fail(BINARY.values, Arr.join(problems, '; '))
    : pass(BINARY.values, plural(read.length, 'flag'));
};

/**
 * Every flag of the arguments of `profiles` is one llama-server takes, or the check fails naming each profile with its
 * unknown flags. The reserved flags an old profile may hold are left out, as in the profile editor, which refuses them.
 */
const profileFlags = (catalog: FlagCatalog, profiles: ReadonlyArray<Profile>): CompatCheck => {
  if (!Arr.isReadonlyArrayNonEmpty(profiles)) return skipped(BINARY.profiles, 'there is no profile');
  const lost = Arr.filterMap(profiles, ({ name, args }) => {
    const unknown = Arr.filter(Arr.dedupe(unknownFlags(catalog, args)), (flag) => reservedFlag(flag) === undefined);
    return Arr.isArrayNonEmpty(unknown) ? Result.succeed(`${name} (${Arr.join(unknown, ', ')})`) : Result.failVoid;
  });
  return Arr.isArrayNonEmpty(lost)
    ? fail(BINARY.profiles, `unknown: ${Arr.join(lost, '; ')}`)
    : pass(BINARY.profiles, plural(profiles.length, 'profile'));
};

/** The checks of the `binary` setting, and its build when `--version` gives it. */
const binaryChecks = Effect.gen(function* () {
  const settings = yield* SettingsRepo;
  const hardware = yield* BenchHardware;
  const flags = yield* Flags;
  const profiles = yield* ProfilesRepo;
  const { binary: setting } = yield* settings.get;
  const binary = yield* expandHome(setting);
  const resolved = yield* resolveBinary(binary);
  // An executable file: `which` of an absolute path checks just that.
  const executable = Option.isNone(resolved) ? Option.none<string>() : yield* which(resolved.value);
  if (Option.isNone(executable)) {
    const absent = 'llama-server is not found';
    const checks = [
      fail(BINARY.found, `not found: ${setting} (the binary setting)`),
      ...allSkipped(
        [BINARY.version, BINARY.help, BINARY.managed, BINARY.params, BINARY.values, BINARY.profiles],
        absent,
      ),
    ];
    return { checks, binary, build: null };
  }
  const build = yield* hardware.build(binary);
  const catalog = yield* Effect.option(flags.catalog);
  const saved = yield* profiles.list;
  const unread = 'llama-server --help is not read';
  const checks = [
    pass(BINARY.found, executable.value),
    build === null ? fail(BINARY.version, 'no build number in its output') : pass(BINARY.version, build),
    Option.match(catalog, {
      onNone: () => fail(BINARY.help, 'it failed, or listed no flag'),
      onSome: (c) => pass(BINARY.help, plural(c.flags.length, 'flag')),
    }),
    ...Option.match(catalog, {
      onNone: () => allSkipped([BINARY.managed, BINARY.params, BINARY.values, BINARY.profiles], unread),
      onSome: (c) => {
        const known = (flag: string) => acceptsFlag(c, flag);
        return [
          hasFlags(BINARY.managed, SERVER_FLAGS, known),
          hasFlags(BINARY.params, SERVER_PARAM_FLAGS, known),
          listedValues(c),
          profileFlags(c, saved),
        ];
      },
    }),
  ];
  return { checks, binary, build };
}).pipe(Effect.withSpan('Compat.binaryChecks'));

/** The flags `<bench> --help` lists; none when it fails, times out or lists nothing. */
const benchHelp = Effect.fn('Compat.benchHelp')(
  function* (bench: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(bench, ['--help'], { stdin: 'ignore', stderr: 'ignore', forceKillAfter: '1 second' }),
    );
    const [text, code] = yield* Effect.all([boundedText(handle.stdout, MAX_HELP), handle.exitCode], {
      concurrency: 2,
    });
    const listed = code === 0 ? parseBenchHelp(text) : [];
    return Arr.isArrayNonEmpty(listed) ? Option.some(new Set(listed)) : Option.none<ReadonlySet<string>>();
  },
  Effect.scoped,
  Effect.timeout(HELP_TIMEOUT),
  Effect.orElseSucceed(() => Option.none<ReadonlySet<string>>()),
);

/** The checks of the llama-bench that sits next to `binary` (the expanded `binary` setting). */
const benchChecks = Effect.fn('Compat.benchChecks')(function* (binary: string) {
  const hardware = yield* BenchHardware;
  const bench = benchBinary(binary);
  const found = yield* which(bench);
  if (Option.isNone(found)) {
    return [
      fail(BENCH.found, `not found: ${bench}`),
      ...allSkipped([BENCH.devices, BENCH.help, BENCH.run, BENCH.params], 'llama-bench is not found'),
    ];
  }
  const [devices, help] = yield* Effect.all([hardware.devices(bench), benchHelp(found.value)], {
    concurrency: 2,
  });
  const known = (flag: string) => Option.exists(help, (flags) => flags.has(flag));
  return [
    pass(BENCH.found, found.value),
    devices.error === null
      ? pass(BENCH.devices, plural(devices.devices.length, 'device'))
      : fail(BENCH.devices, devices.error),
    Option.match(help, {
      onNone: () => fail(BENCH.help, 'it failed, or listed no flag'),
      onSome: (flags) => pass(BENCH.help, plural(flags.size, 'flag')),
    }),
    ...(Option.isNone(help)
      ? allSkipped([BENCH.run, BENCH.params], 'llama-bench --help is not read')
      : [hasFlags(BENCH.run, BENCH_FLAGS, known), hasFlags(BENCH.params, PARAM_FLAGS, known)]),
  ];
});

const decodeProps = Schema.decodeUnknownEffect(ServerProps);
const SLEEPING = 'llama-server sleeps: the check would wake it';

// The fields of a slot the monitor reads (`parseSlots`), each of its type.
const decodeSlots = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      n_ctx: Schema.Int.check(Schema.isGreaterThan(0)),
      is_processing: Schema.Boolean,
    }),
  ),
);

/** What a `GET` of llama-server gave when it answered 200, read by `body`; else why there is nothing to read. */
const get = Effect.fnUntraced(function* <A, E>(
  url: string,
  body: (res: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E>,
) {
  const client = yield* LlamaHttp;
  return yield* client.get(url).pipe(
    Effect.mapError(() => 'no answer'),
    Effect.flatMap((res) =>
      res.status === 200
        ? Effect.mapError(body(res), () => 'a reply that cannot be read')
        : Effect.fail(`HTTP ${res.status}`),
    ),
    Effect.scoped,
    Effect.timeoutOrElse({ duration: PROBE_TIMEOUT, orElse: () => Effect.fail('no answer within 2 s') }),
  );
});

/** A 501 is llama-server started without the flag that opens the endpoint (an external server). */
const withoutFlag = (why: string, flag: string) =>
  why === 'HTTP 501' ? `${why} (llama-server runs without ${flag})` : why;

/** The build check: the running server's `build_info` against the binary setting's build. */
const buildCheck = (binary: string | null, running: string | undefined): CompatCheck => {
  if (running === undefined) return skipped(SERVER.build, 'llama-server gives no build_info');
  if (binary === null) return skipped(SERVER.build, 'the build of the binary setting is not known');
  return sameBuild(binary, running)
    ? pass(SERVER.build, running)
    : fail(SERVER.build, `${running} runs, the binary setting is ${binary}`);
};

/** The checks of the running llama-server, and the build it reports (`build_info` of `/props`) when it is read. */
interface ServerResult {
  readonly checks: ReadonlyArray<CompatCheck>;
  readonly build: string | null;
}

/**
 * The checks of the llama-server at `baseUrl`, in order. One that does not answer `/health` skips the others. A
 * sleeping one (`asleep`) is asked `/health` and `/metrics` only: any other request wakes it, or waits for its model.
 * Nothing is asked that takes a slot.
 */
export const serverChecks = Effect.fn('Compat.serverChecks')(function* (
  baseUrl: string,
  options: { readonly asleep: boolean; readonly binaryBuild: string | null },
): Effect.fn.Return<ServerResult, never, LlamaHttp> {
  const health = yield* get(`${baseUrl}/health`, () => Effect.void).pipe(
    Effect.match({ onFailure: (why) => fail(SERVER.health, why), onSuccess: () => pass(SERVER.health) }),
  );
  if (health.status === 'fail') {
    const rest = allSkipped(Arr.drop(SERVER_CHECKS, 1), 'llama-server does not answer /health');
    return { checks: [health, ...rest], build: null };
  }
  const metrics = yield* get(`${baseUrl}/metrics`, (res) => res.text).pipe(
    Effect.match({
      onFailure: (why) => fail(SERVER.metrics, withoutFlag(why, '--metrics')),
      onSuccess: (text) => {
        const names = Arr.filter(Arr.fromIterable(parsePrometheus(text).keys()), Str.startsWith('llamacpp:'));
        return Arr.isArrayNonEmpty(names)
          ? pass(SERVER.metrics, plural(names.length, 'metric'))
          : fail(SERVER.metrics, 'no llamacpp: metric in the reply');
      },
    }),
  );
  if (options.asleep) {
    const rest = [SERVER.props, SERVER.fields, SERVER.build, SERVER.slots];
    return { checks: [health, metrics, ...allSkipped(rest, SLEEPING)], build: null };
  }

  const props = yield* readProps(baseUrl).pipe(
    Effect.mapError((failure) =>
      failure.reason === 'status'
        ? `HTTP ${failure.status}`
        : failure.reason === 'body'
          ? 'a reply that is not JSON'
          : 'no answer within 2 s',
    ),
    Effect.flatMap((json) => Effect.mapError(decodeProps(json), () => 'a reply that is not an object')),
    Effect.result,
  );
  const propsChecks = Result.match(props, {
    onFailure: (why) => [fail(SERVER.props, why), ...allSkipped([SERVER.fields, SERVER.build], '/props is not read')],
    onSuccess: (read) => {
      const missing = Arr.filterMap(PROPS_FIELDS, ([name, field]) =>
        field(read) === undefined ? Result.succeed(name) : Result.failVoid,
      );
      return [
        pass(SERVER.props, read.build_info ?? null),
        Arr.isArrayNonEmpty(missing)
          ? fail(SERVER.fields, `missing: ${Arr.join(missing, ', ')}`)
          : pass(SERVER.fields, plural(PROPS_FIELDS.length, 'field')),
        buildCheck(options.binaryBuild, read.build_info),
      ];
    },
  });

  const build = Result.isSuccess(props) ? (props.success.build_info ?? null) : null;
  if (Result.isSuccess(props) && props.success.is_sleeping === true) {
    return { checks: [health, metrics, ...propsChecks, skipped(SERVER.slots, SLEEPING)], build };
  }

  const slots = yield* get(`${baseUrl}/slots`, (res) => res.json).pipe(
    Effect.flatMap((json) =>
      Effect.mapError(decodeSlots(json), () => 'expected slots with id, n_ctx and is_processing'),
    ),
    Effect.match({
      onFailure: (why) => fail(SERVER.slots, withoutFlag(why, '--slots')),
      onSuccess: (list) => pass(SERVER.slots, plural(list.length, 'slot')),
    }),
  );
  return { checks: [health, metrics, ...propsChecks, slots], build };
});

/** Why the checks of the running llama-server cannot run in `state`, or where it answers. */
const reach = (
  state: ServerState,
): { readonly skip: string } | { readonly baseUrl: string; readonly asleep: boolean } => {
  switch (state.kind) {
    case 'idle':
    case 'crashed':
      return { skip: 'no llama-server is running' };
    case 'starting':
      return { skip: 'llama-server is loading its model' };
    case 'stopping':
      return { skip: 'llama-server is stopping' };
    case 'external':
    case 'ready':
    case 'sleeping':
      return { baseUrl: baseUrlOf(targetOf(state)), asleep: state.kind === 'sleeping' };
  }
};

/**
 * The checks of the llama-server that runs (managed or external), all `skipped` with their reason when none can be
 * asked: a quality benchmark or a benchmark holds it, or it is not up.
 */
const runningChecks = Effect.fn('Compat.runningChecks')(function* (binaryBuild: string | null) {
  const lock = yield* ServerLock;
  const runner = yield* BenchRunner;
  const supervisor = yield* Supervisor;
  const none = (why: string): ServerResult => ({ checks: allSkipped(SERVER_CHECKS, why), build: null });
  if (yield* lock.qualityRunning) return none('a quality benchmark is running');
  if (yield* runner.busy) return none('a benchmark is running');
  const state = yield* supervisor.state;
  const where = reach(state);
  if ('skip' in where) return none(where.skip);
  const apiKey = yield* supervisor.apiKey;
  return yield* serverChecks(where.baseUrl, { asleep: where.asleep, binaryBuild }).pipe(
    Effect.updateService(LlamaHttp, keyed(apiKey)),
  );
});

/**
 * `text` with the home directory written `~` (`/home/me/llama.cpp/…` as `~/llama.cpp/…`): the report is meant to be
 * pasted in a public issue, where the user's name and folders have no place.
 */
export const withoutHome =
  (home: string) =>
  (text: string): string => {
    if (home === '' || home === '/') return text;
    const short = Str.replaceAll(`${home}/`, '~/')(text);
    return short === home ? '~' : short;
  };

/**
 * One compatibility run: the `binary` setting, the llama-bench next to it and the llama-server that runs, each check
 * bounded (a few seconds in all). Nothing is stored, and nothing is started or stopped.
 */
export const runCompat = Effect.fn('Compat.run')(function* () {
  const info = yield* AppInfo;
  const home = yield* homeDir;
  const hide = withoutHome(home);
  const binary = yield* binaryChecks;
  const [bench, server] = yield* Effect.all([benchChecks(binary.binary), runningChecks(binary.build)], {
    concurrency: 2,
  });
  const checks = Arr.map([...binary.checks, ...bench, ...server.checks], (check) =>
    check.detail === null ? check : { ...check, detail: hide(check.detail) },
  );
  const report: CompatReport = compatReport(checks, {
    version: info.version,
    build: binary.build,
    serverBuild: server.build,
  });
  return report;
});
