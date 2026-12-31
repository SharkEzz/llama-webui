import {
  flagNameOf,
  LAUNCH_LOG_PREFIX,
  P2P_LOG_LINE,
  type Profile,
  type Settings,
  shellQuote,
} from '@llama-webui/shared';
import { Array as Arr, Config, ConfigProvider, Effect, Option, Path, Predicate, Record, String as Str } from 'effect';
import { expandHomeIn, homeDir } from '../config/Home.ts';
import { dyingWithUs } from '../process/setpriv.ts';

/** What the supervisor runs for a profile, and what it tells about it. */
export interface BuiltCommand {
  /** `setpriv --pdeathsig KILL --`, then the server's command: llama-server dies with llama-webui. */
  readonly argv: ReadonlyArray<string>;
  /** The server's command, shell-quoted, without the `setpriv` prefix. */
  readonly display: string;
  readonly cwd: string;
  /** The model, as llama-server opens it from `cwd`: the profile may name another one since. */
  readonly modelPath: string;
  /** The settings' variables, then the profile's: what is laid over llama-webui's own environment. */
  readonly env: Readonly<Record<string, string>>;
  /** `GGML_CUDA_P2P` is set, in `env` or in llama-webui's environment. */
  readonly p2p: boolean;
  /** The API key llama-server asks for, null without one: the requests of llama-webui send it. Never displayed. */
  readonly apiKey: string | null;
  /** llama-server is given a key and a certificate: it speaks HTTPS, and no longer plain HTTP. */
  readonly https: boolean;
  /** Its `--api-prefix`, before the path of every request; empty without one. */
  readonly prefix: string;
  readonly host: string;
  readonly port: number;
  readonly profileName: string;
  readonly profileId: number;
  /** When the profile was last changed, as it was launched. */
  readonly profileUpdatedAt: number;
}

/** Flags that set llama-server's log verbosity; with none, the command adds `-lv 4`. */
export const VERBOSITY_FLAGS = ['-lv', '--verbosity', '--log-verbosity', '-v', '--verbose', '--log-verbose'];

/**
 * The verbosity llama-webui runs llama-server at: 4 is the first level that logs the buffer sizes (model, KV, compute)
 * the Topology page reads. A profile that sets its own (a flag above, or `LLAMA_ARG_LOG_VERBOSITY` in its environment
 * or the global one of the settings) keeps it.
 */
const DEFAULT_VERBOSITY = '4';

const P2P_VARIABLE = 'GGML_CUDA_P2P';

const API_KEY_FLAG = '--api-key';
const API_KEY_VARIABLE = 'LLAMA_API_KEY';

/** The files that make llama-server speak HTTPS, each null when it is not given. */
export interface SslFiles {
  readonly key: string | null;
  readonly cert: string | null;
}

const SSL_KEY = { flag: '--ssl-key-file', variable: 'LLAMA_ARG_SSL_KEY_FILE' } as const;
const SSL_CERT = { flag: '--ssl-cert-file', variable: 'LLAMA_ARG_SSL_CERT_FILE' } as const;

const PREFIX_FLAG = '--api-prefix';
const PREFIX_VARIABLE = 'LLAMA_ARG_API_PREFIX';

const setsVerbosity = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>>): boolean =>
  Arr.some(args, (arg) => Arr.contains(VERBOSITY_FLAGS, flagNameOf(arg))) || Record.has(env, 'LLAMA_ARG_LOG_VERBOSITY');

/** The first key of a list separated by commas, as llama-server reads `--api-key` and `LLAMA_API_KEY`. */
const firstKey = (keys: string): Option.Option<string> => Arr.findFirst(Str.split(keys, ','), Str.isNonEmpty);

/** The key of the first `--api-key <keys>` or `--api-key=<keys>` of `args` that holds one. */
const apiKeyOfArgs = (args: ReadonlyArray<string>): Option.Option<string> =>
  Arr.findFirst(args, (arg, index) => {
    if (flagNameOf(arg) !== API_KEY_FLAG) return Option.none();
    if (Str.includes('=')(arg)) return firstKey(Str.slice(API_KEY_FLAG.length + 1)(arg));
    return Option.flatMap(Arr.get(args, index + 1), firstKey);
  });

/**
 * The value llama-server takes for `flag`: that of its last occurrence in `args`, its name written with `-` or `_`. An
 * empty one is a value too: it takes back what a variable gave.
 */
const lastValueOf = (args: ReadonlyArray<string>, flag: string): Option.Option<string> =>
  Arr.findLastIndex(args, (arg) => Str.replaceAll('_', '-')(arg) === flag).pipe(
    Option.flatMap((index) => Arr.get(args, index + 1)),
  );

/** The value of an optional text field of a profile, none when it is absent or empty. */
const given = (file: string | undefined): string | null =>
  Predicate.isUndefined(file) || Str.isEmpty(file) ? null : file;

/**
 * The files a profile opens, as llama-server will see them: `~` expanded everywhere, the model, the projector and the
 * draft model resolved from the profile's folder, which defaults to `cwd` (llama-webui's own).
 */
export const profilePaths = (options: {
  readonly profile: Pick<Profile, 'model' | 'mmproj' | 'draft' | 'cwd'>;
  readonly home: string;
  readonly cwd: string;
  readonly path: Path.Path;
}): {
  readonly cwd: string;
  readonly model: string;
  readonly mmproj: string | null;
  readonly draft: string | null;
} => {
  const { profile, home, path } = options;
  const cwd =
    Predicate.isUndefined(profile.cwd) || Str.isEmpty(profile.cwd)
      ? options.cwd
      : expandHomeIn(profile.cwd, home, path);
  const resolved = (file: string) => path.resolve(cwd, expandHomeIn(file, home, path));
  const optional = (file: string | undefined) => {
    const value = given(file);
    return value === null ? null : resolved(value);
  };
  return {
    cwd,
    model: resolved(profile.model),
    mmproj: optional(profile.mmproj),
    draft: optional(profile.draft),
  };
};

/** Effectful `profilePaths`: resolves `homeDir` and `Path.Path` once for `profile`. */
export const resolveProfilePaths = Effect.fnUntraced(function* (
  profile: Pick<Profile, 'model' | 'mmproj' | 'draft' | 'cwd'>,
) {
  const path = yield* Path.Path;
  const home = yield* homeDir;
  return profilePaths({ profile, home, cwd: path.resolve('.'), path });
});

/**
 * The command of a profile under these settings. llama-server runs without a shell: `~` is expanded here (in the
 * binary, the model, the projector and the draft model), relative paths stay relative to its folder. The draft model
 * (`-md`) and the speculative decoding types (`--spec-type`) follow the projector. The API key of the settings is passed
 * as `LLAMA_API_KEY`, which the command does not show, unless the profile has its own `--api-key`; a `LLAMA_API_KEY` of
 * the settings' variables or of the profile's wins over it. `https` is read as llama-server reads it: each file from the
 * profile's arguments, then the variables, and both are needed; `prefix` too.
 */
export const commandOf = (options: {
  readonly profile: Profile;
  readonly settings: Pick<Settings, 'binary' | 'host' | 'port' | 'apiKey' | 'env'>;
  readonly home: string;
  readonly cwd: string;
  readonly p2pInEnvironment: boolean;
  readonly apiKeyInEnvironment: string | null;
  readonly sslFilesInEnvironment: SslFiles;
  readonly prefixInEnvironment: string | null;
  readonly path: Path.Path;
}): BuiltCommand => {
  const { profile, settings, home, path } = options;
  const host = profile.host ?? settings.host;
  const port = profile.port ?? settings.port;
  const ownKey = apiKeyOfArgs(profile.args);
  // The settings' key and variables, then the profile's: a profile variable with the same name wins.
  const env: Record<string, string> = {
    ...(Option.isSome(ownKey) || Str.isEmpty(settings.apiKey) ? {} : { [API_KEY_VARIABLE]: settings.apiKey }),
    ...settings.env,
    ...profile.env,
  };
  // What is laid over the environment hides what llama-webui's own holds, an empty variable too.
  const inherited = Record.get(env, API_KEY_VARIABLE).pipe(
    Option.orElse(() => Option.fromNullishOr(options.apiKeyInEnvironment)),
  );
  const apiKey = ownKey.pipe(
    Option.orElse(() => Option.flatMap(inherited, firstKey)),
    Option.getOrNull,
  );
  const valueOf = (flag: string, variable: string, inEnv: string | null) =>
    lastValueOf(profile.args, flag).pipe(
      Option.orElse(() => Record.get(env, variable)),
      Option.orElse(() => Option.fromNullishOr(inEnv)),
      Option.getOrElse(() => ''),
    );
  const hasFile = ({ flag, variable }: typeof SSL_KEY | typeof SSL_CERT, inEnv: string | null) =>
    Str.isNonEmpty(valueOf(flag, variable, inEnv));
  const ssl = options.sslFilesInEnvironment;
  const optional = (flag: string, file: string | undefined) => {
    const value = given(file);
    return value === null ? [] : [flag, expandHomeIn(value, home, path)];
  };
  const specType = given(profile.specType);
  const paths = profilePaths({ profile, home, cwd: options.cwd, path });
  const server = [
    expandHomeIn(settings.binary, home, path),
    '-m',
    expandHomeIn(profile.model, home, path),
    ...optional('-mm', profile.mmproj),
    ...optional('-md', profile.draft),
    ...(specType === null ? [] : ['--spec-type', specType]),
    ...profile.args,
    ...(setsVerbosity(profile.args, env) ? [] : ['-lv', DEFAULT_VERBOSITY]),
    '--host',
    host,
    '--port',
    `${port}`,
    '--metrics',
    '--slots',
    '--props',
  ];
  return {
    argv: dyingWithUs(server),
    display: shellQuote(server),
    cwd: paths.cwd,
    modelPath: paths.model,
    env,
    p2p: Record.has(env, P2P_VARIABLE) || options.p2pInEnvironment,
    apiKey,
    https: hasFile(SSL_KEY, ssl.key) && hasFile(SSL_CERT, ssl.cert),
    prefix: valueOf(PREFIX_FLAG, PREFIX_VARIABLE, options.prefixInEnvironment),
    host,
    port,
    profileName: profile.name,
    profileId: profile.id,
    profileUpdatedAt: profile.updatedAt,
  };
};

/**
 * The variable `name` of `env` (llama-webui's own environment by default, which llama-server inherits), an empty value
 * kept: read by a provider of its own, as the default one reads it as absent.
 */
const inEnvironment = (name: string, env?: Record<string, string>): Effect.Effect<Option.Option<string>> =>
  Effect.suspend(() =>
    Config.option(Config.String(name)).parse(ConfigProvider.fromEnv({ env, preserveEmptyStrings: true })),
  ).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/**
 * Whether `GGML_CUDA_P2P` is in `env`, whatever its value: llama.cpp only looks for the variable, so an empty one
 * enables peer-to-peer too.
 */
export const p2pInEnvironment = (env?: Record<string, string>): Effect.Effect<boolean> =>
  Effect.map(inEnvironment(P2P_VARIABLE, env), Option.isSome);

/** The keys of `LLAMA_API_KEY` in `env`, null when it is not set. */
export const apiKeyInEnvironment = (env?: Record<string, string>): Effect.Effect<string | null> =>
  Effect.map(inEnvironment(API_KEY_VARIABLE, env), Option.getOrNull);

/** The `LLAMA_ARG_API_PREFIX` of `env`, null when it is not set. */
export const prefixInEnvironment = (env?: Record<string, string>): Effect.Effect<string | null> =>
  Effect.map(inEnvironment(PREFIX_VARIABLE, env), Option.getOrNull);

/** The variables `names` that llama-webui's own environment sets, which llama-server inherits. */
export const variablesInEnvironment = (names: ReadonlyArray<string>): Effect.Effect<Record<string, string>> =>
  Effect.forEach(names, (name) =>
    Effect.map(
      inEnvironment(name),
      Option.map((value) => [name, value] as const),
    ),
  ).pipe(Effect.map((found) => Record.fromEntries(Arr.getSomes(found))));

/** The files `LLAMA_ARG_SSL_KEY_FILE` and `LLAMA_ARG_SSL_CERT_FILE` name in `env`. */
export const sslFilesInEnvironment = (env?: Record<string, string>): Effect.Effect<SslFiles> =>
  Effect.all({
    key: Effect.map(inEnvironment(SSL_KEY.variable, env), Option.getOrNull),
    cert: Effect.map(inEnvironment(SSL_CERT.variable, env), Option.getOrNull),
  });

/**
 * The command of a profile, with the home folder, llama-webui's working directory, and what llama-server inherits from
 * llama-webui's environment (`GGML_CUDA_P2P`, `LLAMA_API_KEY`, the files of HTTPS, the API prefix).
 */
export const buildCommand = Effect.fn('command.buildCommand')(function* (options: {
  readonly profile: Profile;
  readonly settings: Settings;
}) {
  const path = yield* Path.Path;
  const home = yield* homeDir;
  const p2p = yield* p2pInEnvironment();
  const apiKey = yield* apiKeyInEnvironment();
  const ssl = yield* sslFilesInEnvironment();
  const prefix = yield* prefixInEnvironment();
  const cwd = path.resolve('.');
  return commandOf({
    ...options,
    home,
    cwd,
    p2pInEnvironment: p2p,
    apiKeyInEnvironment: apiKey,
    sslFilesInEnvironment: ssl,
    prefixInEnvironment: prefix,
    path,
  });
});

/**
 * The lines llama-webui writes to the log ring when it launches llama-server: the command, then what the Topology page
 * cannot read from llama-server's own output. llama.cpp enables CUDA peer-to-peer as soon as `GGML_CUDA_P2P` exists,
 * whatever its value, and logs nothing about it.
 */
export const launchLines = (cmd: Pick<BuiltCommand, 'display' | 'p2p'>): ReadonlyArray<string> => [
  `${LAUNCH_LOG_PREFIX} ${cmd.display}`,
  ...(cmd.p2p ? [P2P_LOG_LINE] : []),
];
