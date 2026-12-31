import { Config, Context, Effect, Layer, Option, Path } from 'effect';
import type { CliFlags } from './Cli.ts';
import { DEFAULT_HOST, DEFAULT_PORT } from './defaults.ts';
import { expandHomeIn, homeDir } from './Home.ts';

/** A flag that was given, else `config`. */
const flagOr = <A>(flag: Option.Option<A>, config: Config.Config<A>): Config.Config<A> =>
  Option.match(flag, { onNone: () => config, onSome: Config.succeed });

const noFlags: CliFlags = { host: Option.none(), port: Option.none(), dataDir: Option.none(), envOverride: false };

/** Where the app listens and keeps its data. */
export class AppConfig extends Context.Service<
  AppConfig,
  {
    /** `--host`, else `LLAMA_WEBUI_HOST`, else `127.0.0.1`: local only. */
    readonly host: string;
    /** `--port`, else `LLAMA_WEBUI_PORT`, else 7860. */
    readonly port: number;
    /**
     * `--data-dir`, else `LLAMA_WEBUI_DATA_DIR`, else `$XDG_DATA_HOME/llama-webui`, else `~/.local/share/llama-webui`.
     * `~` and `~/…` are the home directory (a shell leaves them as they are in `.env` and after `--data-dir=`). Not
     * created here.
     */
    readonly dataDir: string;
    /** `LLAMA_WEBUI_DEV=1`: the server runs from source under `pnpm dev`. */
    readonly dev: boolean;
    /** Where the Effect DevTools listen, in dev only: `LLAMA_WEBUI_DEVTOOLS_URL`, else `ws://localhost:34437`. */
    readonly devToolsUrl: string;
  }
>()('@llama-webui/app/server/config/AppConfig') {
  /** A flag wins over its variable, a variable over the default (an empty variable counts as unset). */
  static readonly layerWith = (flags: CliFlags): Layer.Layer<AppConfig, Config.ConfigError> =>
    Layer.effect(
      AppConfig,
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = yield* homeDir;
        const dataHome = Config.String('XDG_DATA_HOME').pipe(Config.withDefault(path.join(home, '.local', 'share')));
        return yield* Config.all({
          host: flagOr(flags.host, Config.String('LLAMA_WEBUI_HOST').pipe(Config.withDefault(DEFAULT_HOST))),
          port: flagOr(flags.port, Config.Port('LLAMA_WEBUI_PORT').pipe(Config.withDefault(DEFAULT_PORT))),
          dataDir: flagOr(
            flags.dataDir,
            Config.String('LLAMA_WEBUI_DATA_DIR').pipe(
              Config.orElse(() => dataHome.pipe(Config.map((dir) => path.join(dir, 'llama-webui')))),
            ),
          ).pipe(Config.map(expandHomeIn(home, path))),
          dev: Config.Boolean('LLAMA_WEBUI_DEV').pipe(Config.withDefault(false)),
          devToolsUrl: Config.String('LLAMA_WEBUI_DEVTOOLS_URL').pipe(Config.withDefault('ws://localhost:34437')),
        });
      }),
    ).pipe(Layer.provide(Path.layer));

  /** From the environment and the defaults, without flags. */
  static readonly layer: Layer.Layer<AppConfig, Config.ConfigError> = AppConfig.layerWith(noFlags);
}
