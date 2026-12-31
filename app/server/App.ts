import { NodeSocket } from '@effect/platform-node';
import { Effect, Layer, Metric, Schema, String as Str } from 'effect';
import { BenchHardware } from './bench/BenchHardware.ts';
import { BenchRunner } from './bench/BenchRunner.ts';
import { BenchRunsRepo } from './bench/BenchRunsRepo.ts';
import { SweepsRepo } from './bench/SweepsRepo.ts';
import { ChatRuns } from './chat/ChatRuns.ts';
import { ConversationsRepo } from './chat/ConversationsRepo.ts';
import { AppConfig } from './config/AppConfig.ts';
import { AppInfo } from './config/AppInfo.ts';
import * as Db from './db/Db.ts';
import { Downloads } from './downloads/Downloads.ts';
import { DownloadsRepo } from './downloads/DownloadsRepo.ts';
import { Flags } from './flags/Flags.ts';
import { CpuInfo } from './hardware/CpuInfo.ts';
import { PciIds } from './hardware/PciIds.ts';
import { HfClient } from './hf/HfClient.ts';
import { HfGguf } from './hf/HfGguf.ts';
import { HfHttp } from './hf/HfHttp.ts';
import { HttpLive } from './http/HttpLive.ts';
import { LlamaHttp } from './llama/LlamaHttp.ts';
import { LlamaBuilder } from './llamaBuild/LlamaBuilder.ts';
import { LlamaRepo } from './llamaBuild/LlamaRepo.ts';
import { LogRing } from './logs/LogRing.ts';
import { DryRuns } from './memory/DryRuns.ts';
import { Memory } from './memory/Memory.ts';
import { ActiveWrites } from './models/ActiveWrites.ts';
import { GgufReader } from './models/GgufReader.ts';
import { ModelCacheRepo } from './models/ModelCacheRepo.ts';
import { ModelSourcesRepo } from './models/ModelSourcesRepo.ts';
import { ModelUpdates } from './models/ModelUpdates.ts';
import { SetAsideRestored } from './models/setAside.ts';
import { Monitor } from './monitor/Monitor.ts';
import { Placement } from './monitor/Placement.ts';
import { ProfilesRepo } from './profiles/ProfilesRepo.ts';
import { QualityDatasets } from './quality/QualityDatasets.ts';
import { QualityRunner } from './quality/QualityRunner.ts';
import { QualityRunsRepo } from './quality/QualityRunsRepo.ts';
import * as DevToolsWire from './runtime/DevToolsWire.ts';
import * as Otlp from './runtime/Otlp.ts';
import { ServerLock } from './runtime/ServerLock.ts';
import { Shutdown } from './runtime/Shutdown.ts';
import { SettingsRepo } from './settings/SettingsRepo.ts';
import { ExternalWatch } from './supervisor/ExternalWatch.ts';
import { Supervisor } from './supervisor/Supervisor.ts';
import { TuningHardware } from './tuning/TuningHardware.ts';
import { TuningMemo } from './tuning/TuningMemo.ts';
import { WsHub } from './ws/WsHub.ts';

/**
 * The services the routes use, built before the HTTP server opens its port and undone after it closed: the database is
 * opened (and brought up to date) first. The watch of a server started by hand is built last and undone first: no look
 * runs while the rest stops; it skips its looks while the bench runner is busy (a benchmark owns the port). The bench
 * runner is under it, and over what it reads (the monitor's last snapshot, the supervisor): its runs are interrupted
 * and saved `interrupted` before the rest stops, without restarting llama-server. The monitor, the placement, the chat's replies and the download queue are under it: they
 * end, the collectors' programs with the monitor, the replies saved and the running transfer stopped (its `.part` kept,
 * its row left `downloading` for the next start), before the supervisor stops llama-server, while the ring, the hub
 * they write to and the database are still up. Their shutdown steps (`Shutdown.before`) are registered after the hub's,
 * so they run before it flushes its last messages. The files a deletion cut short had set aside get their names back
 * (`SetAsideRestored`) before anything else can read or delete a model. The models are scanned and read on each request (the summaries
 * cached in the database, the last GGUFs read in memory); the Hub is reached through its own client (`HfClient` on
 * `HfHttp`, beside `LlamaHttp`), the queue's transfers through `HfHttp`; the downloads a model must not be deleted
 * under are the queued and running rows of the `downloads` table (`ActiveWrites.layer`). The tuning's hardware sits
 * beside the bench runner, over the monitor and the bench's hardware it reads; its memos (the last estimate and disk
 * measure of each model) live with the runtime. The quality runs are stored beside the bench's runs, and the lock that
 * keeps a quality run, a benchmark and a build of llama.cpp apart (`ServerLock`, which the bench runner registers with) sits with the
 * repositories, under the three. The quality runner sits beside the chat's replies, over the supervisor and the server it
 * asks: its shutdown step saves the run in progress `interrupted` and stops it while llama-server still answers, before
 * the supervisor stops it. Its datasets (`QualityDatasets`, downloaded from the Hub through `HfHttp` into the data folder)
 * sit beside the Hub's client. The dry runs of the models (`DryRuns`) are under the supervisor, which asks for one before
 * each launch; the memory map (`Memory`) is over the placement it is checked against. The clone of llama.cpp
 * (`LlamaRepo`, in the data folder) sits beside the models' updates: a clone or a fetch in progress ends with it. The
 * builds made from it (`LlamaBuilder`) are over it, and over the supervisor, which says the program that runs: a build
 * in progress is stopped by its shutdown step.
 */
const Services = ExternalWatch.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BenchRunner.layer, TuningHardware.layer, TuningMemo.layer, Memory.layer)),
  Layer.provideMerge(
    Layer.mergeAll(
      Monitor.layer,
      Placement.layer,
      ChatRuns.layer,
      QualityRunner.layer,
      Downloads.layer,
      ModelUpdates.layer,
      LlamaBuilder.layer.pipe(Layer.provideMerge(LlamaRepo.layer)),
    ),
  ),
  Layer.provideMerge(SetAsideRestored),
  Layer.provideMerge(Supervisor.layer),
  Layer.provideMerge(Layer.mergeAll(Flags.layer, BenchHardware.layer, DryRuns.layer)),
  Layer.provideMerge(
    Layer.mergeAll(
      LogRing.layer,
      LlamaHttp.layer,
      CpuInfo.layer,
      PciIds.layer,
      Layer.mergeAll(HfGguf.layer.pipe(Layer.provideMerge(HfClient.layer)), QualityDatasets.layer).pipe(
        Layer.provideMerge(HfHttp.layer),
      ),
    ),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      WsHub.layer,
      SettingsRepo.layer,
      ProfilesRepo.layer,
      ConversationsRepo.layer,
      ModelCacheRepo.layer,
      ModelSourcesRepo.layer,
      GgufReader.layer,
      ActiveWrites.layer.pipe(Layer.provideMerge(DownloadsRepo.layer)),
      BenchRunsRepo.layer,
      SweepsRepo.layer,
      QualityRunsRepo.layer,
      ServerLock.layer,
    ),
  ),
  Layer.provideMerge(AppInfo.layer),
  Layer.provideMerge(Db.layer),
);

/** The HTTP server on the services it uses. */
const Http = HttpLive.pipe(Layer.provide(Services));

/** How long the dev start waits to learn whether the DevTools listen: a refused connection on loopback answers at once. */
const PROBE_TIMEOUT = '200 millis';

/** Whether something accepts a TCP connection at the host and port of the WebSocket URL `url`. */
const accepts = (url: string) =>
  Schema.decodeEffect(Schema.URLFromString)(url).pipe(
    Effect.flatMap(({ hostname, port, protocol }) =>
      NodeSocket.makeNet({
        // `[::1]` is how a URL writes an IPv6 host: a connection takes it without the brackets.
        host: Str.replace(/^\[(.*)\]$/, '$1')(hostname),
        port: port === '' ? (protocol === 'wss:' ? 443 : 80) : Number(port),
        openTimeout: PROBE_TIMEOUT,
      }),
    ),
    Effect.flatMap((socket) => socket.reader),
    Effect.scoped,
    Effect.timeout(PROBE_TIMEOUT),
    Effect.isSuccess,
  );

/**
 * In dev (`LLAMA_WEBUI_DEV=1`, set by `vite dev`), the spans and the metrics (`runtime/Metrics.ts`, and the fibers'
 * own) go to the Effect DevTools when they run, in the shape the VS Code extension decodes (`runtime/DevToolsWire.ts`):
 * the DevTools client waits a second for a first connection, which nothing listening would add to each restart. A production
 * start never adds them, nor looks for them.
 */
const DevToolsInDev = Layer.unwrap(
  Effect.gen(function* () {
    const { dev, devToolsUrl } = yield* AppConfig;
    if (!dev) return Layer.empty;
    if (yield* accepts(devToolsUrl)) {
      yield* Effect.logInfo(`Effect DevTools connected (${devToolsUrl})`);
      // The fibers' metrics too (`child_fibers_*`): they cost a little on every fork, so only while the DevTools listen.
      return Layer.merge(DevToolsWire.layer(devToolsUrl), Metric.enableRuntimeMetricsLayer);
    }
    yield* Effect.logInfo(`no Effect DevTools at ${devToolsUrl}: start them, then save a server file`);
    return Layer.empty;
  }),
);

/**
 * The whole application but its configuration. `Shutdown.layerRunner` is built last, so its finalizer is the first
 * to run when the app stops: the shutdown steps run while the HTTP server still serves and clients are connected.
 * `Otlp.layer` sits at the bottom so startup spans are captured, `DevToolsInDev` wraps its tracer in dev, and the
 * final OTLP flush runs last on shutdown (after `Shutdown.run` and the services).
 */
export const App = Shutdown.layerRunner.pipe(
  Layer.provide(Http),
  Layer.provide(Shutdown.layer),
  Layer.provide(DevToolsInDev),
  Layer.provide(Otlp.layer),
);
