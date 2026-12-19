import {
  type CompatCheck,
  type CompatGroup,
  type CompatReport,
  type CompatRequest,
  compatReport,
  PARAM_FLAGS,
  ServerProps,
  type ServerState,
} from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Result, Schema, Stream, String as Str } from 'effect';
import type { HttpClientResponse } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { parseBenchHelp } from 'llamacpp-js/bench';
import { probeUrl } from 'llamacpp-js/client';
import { parsePrometheus } from 'llamacpp-js/metrics';
import { benchBinary } from 'llamacpp-js/node';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { which } from '../bench/which.ts';
import { failureMessage } from '../chat/request.ts';
import { AppInfo } from '../config/AppInfo.ts';
import { expandHome } from '../config/Home.ts';
import { Flags } from '../flags/Flags.ts';
import { type ChatChunk, streamChat } from '../llama/chatStream.ts';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { readProps } from '../llama/probes.ts';
import { boundedText } from '../process/bounded.ts';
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

/** Tuning adds these server-only flags to the shared parameters in `tuning/estimate.ts`. */
const SERVER_PARAM_FLAGS = [...PARAM_FLAGS, '-c', '--fit', '--load-mode', '--numa'];

/** The fields of `/props` the app reads, by their path. */
const PROPS_FIELDS: ReadonlyArray<readonly [string, (props: ServerProps) => unknown]> = [
  ['build_info', (props) => props.build_info],
  ['model_path', (props) => props.model_path],
  ['total_slots', (props) => props.total_slots],
  ['default_generation_settings.n_ctx', (props) => props.default_generation_settings?.n_ctx],
];

/** How long one request to llama-server may take, the chat reply apart. */
const PROBE_TIMEOUT = '2 seconds';
/** How long the reply of a few tokens may take. */
const CHAT_TIMEOUT = '15 seconds';
/** How long `llama-bench --help` may run, and how much it may print. */
const HELP_TIMEOUT = '5 seconds';
const MAX_HELP = 1024 * 1024;
/** The reply asked of llama-server: a few tokens are enough to see a stream and its timings. */
const CHAT_TOKENS = 4;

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
  slots: define('server', 'slots', '/slots lists the slots'),
  chat: define('server', 'chat', 'a chat reply streams'),
  timings: define('server', 'chat.timings', 'the chat reply ends with its timings'),
};
/** Every check of the running llama-server, in the order they run. */
const SERVER_CHECKS: ReadonlyArray<Check> = [
  SERVER.health,
  SERVER.metrics,
  SERVER.props,
  SERVER.fields,
  SERVER.slots,
  SERVER.chat,
  SERVER.timings,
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

/** The checks of the `binary` setting, and its build when `--version` gives it. */
const binaryChecks = Effect.gen(function* () {
  const settings = yield* SettingsRepo;
  const hardware = yield* BenchHardware;
  const flags = yield* Flags;
  const { binary: setting } = yield* settings.get;
  const binary = yield* expandHome(setting);
  const resolved = yield* resolveBinary(binary);
  // An executable file: `which` of an absolute path checks just that.
  const executable = Option.isNone(resolved) ? Option.none<string>() : yield* which(resolved.value);
  if (Option.isNone(executable)) {
    const absent = 'llama-server is not found';
    const checks = [
      fail(BINARY.found, `not found: ${setting} (the binary setting)`),
      ...allSkipped([BINARY.version, BINARY.help, BINARY.managed, BINARY.params], absent),
    ];
    return { checks, binary, build: null };
  }
  const build = yield* hardware.build(binary);
  const catalog = yield* Effect.option(flags.refresh(binary));
  const known = (flag: string) => Option.exists(catalog, (c) => c.byName.has(flag));
  const unread = 'llama-server --help is not read';
  const checks = [
    pass(BINARY.found, executable.value),
    build === null ? fail(BINARY.version, 'no build number in its output') : pass(BINARY.version, build),
    Option.match(catalog, {
      onNone: () => fail(BINARY.help, 'it failed, or listed no flag'),
      onSome: (c) => pass(BINARY.help, plural(c.flags.length, 'flag')),
    }),
    ...(Option.isNone(catalog)
      ? allSkipped([BINARY.managed, BINARY.params], unread)
      : [hasFlags(BINARY.managed, SERVER_FLAGS, known), hasFlags(BINARY.params, SERVER_PARAM_FLAGS, known)]),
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

// The monitor's parseSlots defaults a missing is_processing to false. Only a valid slot can be known idle.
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

const hasText = (chunk: ChatChunk) =>
  Arr.some(
    chunk.choices ?? [],
    (choice) => Str.isNonEmpty(choice.delta?.content ?? '') || Str.isNonEmpty(choice.delta?.reasoning_content ?? ''),
  );

/** The reply of a few tokens: its chunks, or why it did not come. */
const chatReply = (baseUrl: string) =>
  streamChat(baseUrl, {
    messages: [{ role: 'user', content: 'Hi' }],
    stream: true,
    max_tokens: CHAT_TOKENS,
  }).pipe(
    Stream.runCollect,
    Effect.mapError(failureMessage),
    Effect.timeoutOrElse({ duration: CHAT_TIMEOUT, orElse: () => Effect.fail('no reply within 15 s') }),
  );

/**
 * The checks of the llama-server at `baseUrl`, in order. One that does not answer `/health` skips the others. A
 * sleeping one (`asleep`) is asked `/health` and `/metrics` only: any other request wakes it, or waits for its model.
 * The chat reply is asked only with `chat`: it takes a slot, whose cached context (the conversation in progress) it
 * replaces. It is skipped when every slot is busy: it would wait for a slot.
 */
export const serverChecks = Effect.fn('Compat.serverChecks')(function* (
  baseUrl: string,
  options: { readonly asleep: boolean; readonly chat: boolean },
) {
  const health = yield* get(`${baseUrl}/health`, () => Effect.void).pipe(
    Effect.match({ onFailure: (why) => fail(SERVER.health, why), onSuccess: () => pass(SERVER.health) }),
  );
  if (health.status === 'fail') {
    return [health, ...allSkipped(Arr.drop(SERVER_CHECKS, 1), 'llama-server does not answer /health')];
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
    const rest = [SERVER.props, SERVER.fields, SERVER.slots, SERVER.chat, SERVER.timings];
    return [health, metrics, ...allSkipped(rest, SLEEPING)];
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
    onFailure: (why) => [fail(SERVER.props, why), skipped(SERVER.fields, '/props is not read')],
    onSuccess: (read) => {
      const missing = Arr.filterMap(PROPS_FIELDS, ([name, field]) =>
        field(read) === undefined ? Result.succeed(name) : Result.failVoid,
      );
      return [
        pass(SERVER.props, read.build_info ?? null),
        Arr.isArrayNonEmpty(missing)
          ? fail(SERVER.fields, `missing: ${Arr.join(missing, ', ')}`)
          : pass(SERVER.fields, plural(PROPS_FIELDS.length, 'field')),
      ];
    },
  });

  if (Result.isSuccess(props) && props.success.is_sleeping === true) {
    return [health, metrics, ...propsChecks, ...allSkipped([SERVER.slots, SERVER.chat, SERVER.timings], SLEEPING)];
  }

  const slots = yield* get(`${baseUrl}/slots`, (res) => res.json).pipe(
    Effect.flatMap((json) =>
      Effect.mapError(decodeSlots(json), () => 'expected slots with id, n_ctx and is_processing'),
    ),
    Effect.result,
  );
  const slotsCheck = Result.match(slots, {
    onFailure: (why) => fail(SERVER.slots, withoutFlag(why, '--slots')),
    onSuccess: (list) => pass(SERVER.slots, plural(list.length, 'slot')),
  });
  const checks = [health, metrics, ...propsChecks, slotsCheck];
  const skipChat = (why: string) => [...checks, ...allSkipped([SERVER.chat, SERVER.timings], why)];
  if (!options.chat) {
    return skipChat('not asked: it replaces the cached context of a slot');
  }
  // An external server may deliberately disable /slots while still serving chat.
  if (Result.isFailure(slots) && slots.failure !== 'HTTP 501') {
    return skipChat('cannot determine slot availability');
  }
  if (Result.isSuccess(slots) && Arr.every(slots.success, (s) => s.is_processing)) {
    return skipChat('every slot is busy: the reply would wait for one');
  }

  // Either benchmark may have started during the probes. Keep the permit until the stream ends.
  const lock = yield* ServerLock;
  const reply = yield* chatReply(baseUrl).pipe(lock.whileIdle, Effect.result);
  const chatChecks = Result.match(reply, {
    onFailure: (why) => {
      if (typeof why === 'string') return [fail(SERVER.chat, why), skipped(SERVER.timings, 'no chat reply')];
      const reason = why._tag === 'QualityRunning' ? 'a quality benchmark is running' : 'a benchmark is running';
      return allSkipped([SERVER.chat, SERVER.timings], reason);
    },
    onSuccess: (chunks) => {
      const text = Arr.filter(chunks, hasText).length;
      const timings = Arr.findLast(chunks, (chunk) => chunk.timings !== undefined);
      return [
        text > 0 ? pass(SERVER.chat, plural(text, 'chunk')) : fail(SERVER.chat, 'the reply has no text'),
        Option.match(timings, {
          onNone: () => fail(SERVER.timings, 'no timings in the reply'),
          onSome: (chunk) => pass(SERVER.timings, plural(chunk.timings?.predicted_n ?? 0, 'token')),
        }),
      ];
    },
  });
  return [...checks, ...chatChecks];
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
      return state.status === 'loading'
        ? { skip: 'llama-server is loading its model' }
        : { baseUrl: probeUrl(null, state.port), asleep: state.status === 'sleeping' };
    case 'ready':
    case 'sleeping':
      return { baseUrl: probeUrl(state.host, state.port), asleep: state.kind === 'sleeping' };
  }
};

/**
 * The checks of the llama-server that runs (managed or external), all `skipped` with their reason when none can be
 * asked: a quality benchmark or a benchmark holds it, or it is not up.
 */
const runningChecks = Effect.fn('Compat.runningChecks')(function* (request: CompatRequest) {
  const lock = yield* ServerLock;
  const runner = yield* BenchRunner;
  const supervisor = yield* Supervisor;
  if (yield* lock.qualityRunning) return allSkipped(SERVER_CHECKS, 'a quality benchmark is running');
  if (yield* runner.busy) return allSkipped(SERVER_CHECKS, 'a benchmark is running');
  const state = yield* supervisor.state;
  const where = reach(state);
  if ('skip' in where) return allSkipped(SERVER_CHECKS, where.skip);
  return yield* serverChecks(where.baseUrl, { asleep: where.asleep, chat: request.chat });
});

/**
 * One compatibility run: the `binary` setting, the llama-bench next to it and the llama-server that runs, each check
 * bounded (a few seconds in all). Nothing is stored, and nothing is started or stopped.
 */
export const runCompat = Effect.fn('Compat.run')(function* (request: CompatRequest) {
  const info = yield* AppInfo;
  const binary = yield* binaryChecks;
  const [bench, server] = yield* Effect.all([benchChecks(binary.binary), runningChecks(request)], {
    concurrency: 2,
  });
  const report: CompatReport = compatReport([...binary.checks, ...bench, ...server], {
    version: info.version,
    build: binary.build,
  });
  return report;
});
