import {
  Api,
  compareRuns,
  QUALITY_CATALOGUE,
  QualityBenchmark,
  type QualityBenchmarkEntry,
  type QualityCompareQuery,
  type QualityEstimateQuery,
  QualityNotComparable,
  QualityRunNotFound,
  QualityRunStillRunning,
} from '@llama-webui/shared';
import { Array as Arr, Effect, Equal, type FileSystem, Option, type Path } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { BenchRunsRepo } from '../bench/BenchRunsRepo.ts';
import { hfToken } from '../hf/token.ts';
import type { LlamaHttp } from '../llama/LlamaHttp.ts';
import type { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import type { Supervisor } from '../supervisor/Supervisor.ts';
import { WsHub } from '../ws/WsHub.ts';
import { DEFAULT_TOKENS, estimateOf } from './estimate.ts';
import { totalSlotsOf } from './plan.ts';
import { QualityDatasets } from './QualityDatasets.ts';
import { QualityRunner } from './QualityRunner.ts';
import { QualityRunsRepo } from './QualityRunsRepo.ts';
import { snapshotOf } from './serverSnapshot.ts';

type Taken = FileSystem.FileSystem | Supervisor | ProfilesRepo | Path.Path | LlamaHttp;

/** How many speed benchmarks of a model are looked through for the newest with a `tg`. */
const BENCH_LOOKBACK = 50;

const notFound = () => QualityRunNotFound.make({ message: 'Quality run not found' });

/**
 * The endpoints of `/api/quality`: the catalogue and its datasets, the runs, a run started or resumed in the background
 * through the runner, its cancel, its deletion (`quality-deleted`), the comparison of two runs and the estimate of one.
 */
export const QualityHandlers = HttpApiBuilder.group(
  Api,
  'quality',
  Effect.fn(function* (handlers) {
    const runner = yield* QualityRunner;
    const runs = yield* QualityRunsRepo;
    const datasets = yield* QualityDatasets;
    const benchRuns = yield* BenchRunsRepo;
    const hub = yield* WsHub;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Taken>();

    /** The catalogue, each dataset `cached` on the disk, else `token-required` when gated without a token, else `download`. */
    const benchmarks = Effect.gen(function* () {
      const { token } = yield* hfToken.pipe(Effect.provideContext(services));
      return yield* Effect.forEach(QualityBenchmark.literals, (id) =>
        Effect.map(datasets.cached(id), (cached): QualityBenchmarkEntry => {
          const { label, sizes, defaultSize, gated } = QUALITY_CATALOGUE[id];
          return {
            id,
            label,
            sizes,
            defaultSize,
            gated,
            dataset: cached ? 'cached' : gated && token === null ? 'token-required' : 'download',
          };
        }),
      );
    }).pipe(Effect.withSpan('QualityHandlers.benchmarks'));

    const found = Effect.fn('QualityHandlers.found')(function* (id: number) {
      const run = yield* runs.get(id);
      if (Option.isNone(run)) return yield* notFound();
      return run.value;
    });

    const get = Effect.fn('QualityHandlers.get')(function* (id: number) {
      const run = yield* found(id);
      const items = yield* runs.items(id);
      return { run, items };
    });

    /** A run that is not running deleted with its items; `quality-deleted` once its row went. */
    const remove = Effect.fn('QualityHandlers.remove')(function* (id: number) {
      const run = yield* found(id);
      const current = yield* runner.current;
      if (run.status === 'preparing' || run.status === 'running' || current === id) {
        return yield* QualityRunStillRunning.make({ message: 'This quality run is still running: cancel it first' });
      }
      const went = yield* runs.delete(id);
      if (!went) return yield* notFound();
      yield* hub.publish({ type: 'quality-deleted', payload: { id } });
    });

    /** `b` against `a` on their common questions: runs of one benchmark and one prompt version only. */
    const compare = Effect.fn('QualityHandlers.compare')(function* (query: QualityCompareQuery) {
      const a = yield* found(query.a);
      const b = yield* found(query.b);
      if (a.benchmark !== b.benchmark || a.promptVersion !== b.promptVersion) {
        return yield* QualityNotComparable.make({
          message: 'Runs of different benchmarks or prompts cannot be compared',
        });
      }
      const [itemsA, itemsB] = yield* Effect.all([runs.items(a.id), runs.items(b.id)]);
      return {
        a: a.id,
        b: b.id,
        ...compareRuns(itemsA, itemsB),
        samplingDiffers: !Equal.equals(a.sampling, b.sampling),
      };
    });

    /**
     * The estimate on the server that serves the chat: the runs of the benchmark on its model, the `tg` of its newest
     * successful speed benchmark, its slots. No server (or one that does not answer `/props`): no model, one slot.
     */
    const estimate = Effect.fn('QualityHandlers.estimate')(function* (query: QualityEstimateQuery) {
      const server = yield* snapshotOf.pipe(Effect.provideContext(services), Effect.option);
      const model = Option.flatMapNullishOr(server, (s) => s.modelPath);
      const concurrency = Option.flatMapNullishOr(server, (s) => totalSlotsOf(s.props)).pipe(Option.getOrElse(() => 1));
      const previous = Option.isSome(model)
        ? yield* Effect.map(runs.list, (all) =>
            Arr.filter(all, (run) => run.benchmark === query.benchmark && run.server.modelPath === model.value),
          )
        : [];
      const benchTg = Option.isSome(model)
        ? yield* benchRuns
            .list({
              kind: Option.none(),
              status: Option.some('ok'),
              modelPath: model,
              sweep: 'all',
              limit: BENCH_LOOKBACK,
            })
            .pipe(
              Effect.map((list) => Option.getOrNull(Arr.findFirst(list, (run) => Option.fromNullishOr(run.tg?.tps)))),
            )
        : null;
      return estimateOf({
        requests: query.size * (query.samples ?? 1),
        previous,
        benchTg,
        concurrency,
        defaultTokens: DEFAULT_TOKENS[query.benchmark],
      });
    });

    return handlers
      .handle('benchmarks', () => benchmarks)
      .handle('runs', () =>
        Effect.all({ runs: runs.list, live: runner.live }).pipe(Effect.withSpan('QualityHandlers.runs')),
      )
      .handle('start', ({ payload }) => runner.start(payload))
      .handle('get', ({ params }) => get(params.id))
      .handle('remove', ({ params }) => remove(params.id))
      .handle('cancel', ({ params }) => runner.cancel(params.id))
      .handle('resume', ({ params }) => runner.resume(params.id))
      .handle('compare', ({ query }) => compare(query))
      .handle('estimate', ({ query }) => estimate(query));
  }),
);
