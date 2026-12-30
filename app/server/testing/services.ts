import { NodeServices } from '@effect/platform-node';
import { Array as Arr, Effect, Layer } from 'effect';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { BenchRunner } from '../bench/BenchRunner.ts';
import { BenchRunsRepo } from '../bench/BenchRunsRepo.ts';
import { SweepsRepo } from '../bench/SweepsRepo.ts';
import { ChatRuns } from '../chat/ChatRuns.ts';
import { ConversationsRepo } from '../chat/ConversationsRepo.ts';
import { AppInfo } from '../config/AppInfo.ts';
import * as Db from '../db/Db.ts';
import { Downloads } from '../downloads/Downloads.ts';
import { DownloadsRepo } from '../downloads/DownloadsRepo.ts';
import { Flags } from '../flags/Flags.ts';
import { CpuInfo } from '../hardware/CpuInfo.ts';
import { PciIds } from '../hardware/PciIds.ts';
import { HfClient } from '../hf/HfClient.ts';
import { HfGguf } from '../hf/HfGguf.ts';
import { HfHttp } from '../hf/HfHttp.ts';
import { RequestErrorsLive } from '../http/RequestErrors.ts';
import { LlamaHttp } from '../llama/LlamaHttp.ts';
import { LlamaBuilder } from '../llamaBuild/LlamaBuilder.ts';
import { LlamaRepo } from '../llamaBuild/LlamaRepo.ts';
import { LogRing } from '../logs/LogRing.ts';
import { DryRuns } from '../memory/DryRuns.ts';
import { Memory } from '../memory/Memory.ts';
import { ActiveWrites } from '../models/ActiveWrites.ts';
import { GgufReader } from '../models/GgufReader.ts';
import { ModelCacheRepo } from '../models/ModelCacheRepo.ts';
import { ModelSourcesRepo } from '../models/ModelSourcesRepo.ts';
import { ModelUpdates } from '../models/ModelUpdates.ts';
import { Monitor } from '../monitor/Monitor.ts';
import { Placement } from '../monitor/Placement.ts';
import { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import { QualityDatasets } from '../quality/QualityDatasets.ts';
import { QualityRunner } from '../quality/QualityRunner.ts';
import { QualityRunsRepo } from '../quality/QualityRunsRepo.ts';
import { ServerLock } from '../runtime/ServerLock.ts';
import { Shutdown } from '../runtime/Shutdown.ts';
import { SettingsRepo } from '../settings/SettingsRepo.ts';
import { Supervisor } from '../supervisor/Supervisor.ts';
import { TuningHardware } from '../tuning/TuningHardware.ts';
import { TuningMemo } from '../tuning/TuningMemo.ts';
import { WsHub } from '../ws/WsHub.ts';

/**
 * The services the routes use but the bench runner and the download queue, as `App.ts` builds them (the bench's
 * repositories and hardware read included), on a new in-memory database and the Node
 * platform (the flag catalogue runs llama-server); and the answer to a request that does not decode, which
 * `HttpApiTest.groups` needs as the server's routes do. The monitor is the stub (no program, no tick); the placement
 * follows the supervisor; the tuning's hardware reads the stub monitor (no snapshot: the RAM of `/proc/meminfo`), its
 * memos start empty. The supervisor polls `/health` every 50 ms, and sends SIGKILL 1 s after SIGTERM. The chat's
 * replies are `ChatRuns.layer`'s: building it marks every reply left `streaming` in the database `stopped`
 * (`stopOrphans`) and registers the shutdown step of the replies (saved `stopped` when `Shutdown.run` runs). The
 * downloads that write a model are the queued and running rows of the `downloads` table (`ActiveWrites.layer`, on
 * `DownloadsRepo.layer`). No download queue: a test of the queue builds its own on these services (a second queue on
 * the same table would take its rows). The Hub's client reads `HF_ENDPOINT` and the token from the configuration it is
 * built with: a test sets them (a fake Hub, no token of the user's). The quality runs' repository and the lock that
 * keeps a quality run and a benchmark apart (`ServerLock`, which the bench runner built on these services registers
 * with) sit with the repositories. The quality runner sits beside the chat's replies, its replies bounded at 5 s and every
 * `quality-progress` published; it marks the runs left `preparing` or `running` `interrupted` and registers its shutdown
 * step (the run saved `interrupted`). Its datasets are `QualityDatasets.layerFixed([])`: no download and no data folder
 * (the services have no `AppConfig`), every benchmark `DatasetInvalid`; a test gives its runner the datasets it needs. No dry run
 * before a launch: there is no `llama-fit-params` beside the fake llama-server. No clone of llama.cpp and no way to make
 * one: a test of the clone or of a build gives its own (`LlamaRepo.layerWith`, on a repository of the disk).
 */
export const ServicesWithoutBench = Layer.mergeAll(TuningHardware.layer, TuningMemo.layer, Memory.layer).pipe(
  // No GPU of the machine read from sysfs: a placement from `/models/sse` is the same on every machine.
  Layer.provideMerge(
    Layer.mergeAll(
      Monitor.layerStub,
      Placement.layerWith({ gpus: Effect.succeed([]) }),
      ChatRuns.layer,
      ModelUpdates.layer,
      LlamaBuilder.layerWith({ killTimeout: '1 second', liveEvery: '20 millis' }).pipe(
        Layer.provideMerge(
          LlamaRepo.layerWith({ root: '/nonexistent/llama.cpp', url: '', online: false, fresh: 0, failed: 0 }),
        ),
      ),
      QualityRunner.layerWith({ itemTimeout: '5 seconds', liveThrottle: '0 millis' }),
    ),
  ),
  Layer.provideMerge(Supervisor.layerWith({ killTimeout: '1 second', healthPoll: '50 millis' })),
  Layer.provideMerge(Layer.mergeAll(Flags.layer, BenchHardware.layer, DryRuns.layer)),
  Layer.provideMerge(
    Layer.mergeAll(
      LogRing.layer,
      LlamaHttp.layer,
      CpuInfo.layer,
      PciIds.layer,
      HfGguf.layerWith({ timeout: '10 seconds' }).pipe(
        Layer.provideMerge(HfClient.layer),
        Layer.provideMerge(HfHttp.layer),
      ),
      QualityDatasets.layerFixed([]),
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
      RequestErrorsLive,
    ),
  ),
  Layer.provideMerge(AppInfo.layer),
  Layer.provideMerge(Db.layerAt(':memory:')),
  Layer.provideMerge(Shutdown.layer),
  Layer.provideMerge(NodeServices.layer),
);

/**
 * `ServicesWithoutBench` and the bench runner on them, as `App.ts` builds it: SIGKILL 1 s after a cancel's SIGTERM,
 * 10 ms between two sweep items, 60 s for a stop in progress, a `bench-progress` of new lines every 250 ms at most.
 * Building it marks the runs and sweeps left `running` `interrupted`; it runs nothing until a request.
 */
export const ServicesWithoutQueue = BenchRunner.layerWith({
  killTimeout: '1 second',
  pause: '10 millis',
  stoppingTimeout: '60 seconds',
  liveThrottle: '250 millis',
}).pipe(Layer.provideMerge(ServicesWithoutBench));

/**
 * `ServicesWithoutQueue` and the download queue on them, as the routes use it: `Downloads.layerWith` with no disk
 * space check (no `statfs` of the test's folders), its retries 10 ms apart, a stall after 5 s and every progress
 * published. It transfers from the configured Hub, and only starts on a request (the database is new: nothing to
 * resume).
 */
export const ServicesTest = Downloads.layerWith({
  freeBytes: () => Effect.succeed(null),
  retryDelays: Arr.replicate('10 millis', 5),
  stall: '5 seconds',
  liveEvery: '0 millis',
}).pipe(Layer.provideMerge(ServicesWithoutQueue));
