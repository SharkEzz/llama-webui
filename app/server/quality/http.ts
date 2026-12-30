import {
  Api,
  compareRuns,
  QUALITY_CATALOGUE,
  QualityBenchmark,
  type QualityBenchmarkEntry,
  type QualityCompareQuery,
  type QualityEstimateQuery,
  QualityNotComparable,
  QualityQuestionNotFound,
  type QualityRun,
  QualityRunNotFound,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Effect,
  Equal,
  type FileSystem,
  Option,
  Order,
  type Path,
  Predicate,
  Record as Rec,
} from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { BenchRunsRepo } from '../bench/BenchRunsRepo.ts';
import { hfToken } from '../hf/token.ts';
import type { LlamaHttp } from '../llama/LlamaHttp.ts';
import type { ProfilesRepo } from '../profiles/ProfilesRepo.ts';
import type { Supervisor } from '../supervisor/Supervisor.ts';
import { DEFAULT_TOKENS, estimateOf } from './estimate.ts';
import { shownChoices } from './graders/mcq.ts';
import { totalSlotsOf } from './plan.ts';
import { QualityDatasets } from './QualityDatasets.ts';
import { QualityRunner } from './QualityRunner.ts';
import { QualityRunsRepo } from './QualityRunsRepo.ts';
import { snapshotOf } from './serverSnapshot.ts';

type Taken = FileSystem.FileSystem | Supervisor | ProfilesRepo | Path.Path | LlamaHttp;

/** How many speed benchmarks of a model are looked through for the newest with a `tg`. */
const BENCH_LOOKBACK = 50;

const notFound = () => QualityRunNotFound.make({ message: 'Quality run not found' });

/** A default of the server a run measured: `default_generation_settings.params.<key>` of its recorded `/props`. */
const serverDefault = (run: QualityRun, key: 'temperature' | 'seed'): unknown => {
  const settings = Option.getOrUndefined(Rec.get(run.server.props, 'default_generation_settings'));
  const params = Predicate.hasProperty(settings, 'params') ? settings.params : undefined;
  return Predicate.hasProperty(params, key) ? params[key] : undefined;
};

/**
 * Whether two runs sampled differently: the temperature and the seed they asked, else the default their server recorded
 * (`default_generation_settings.params`); the `max_tokens` they asked, compared as asked (two runs that asked none are
 * the same, whatever their slot's context).
 */
const samplingDiffers = (a: QualityRun, b: QualityRun): boolean =>
  !Equal.equals(a.sampling.maxTokens, b.sampling.maxTokens) ||
  !Equal.equals(
    a.sampling.temperature ?? serverDefault(a, 'temperature'),
    b.sampling.temperature ?? serverDefault(b, 'temperature'),
  ) ||
  !Equal.equals(a.sampling.seed ?? serverDefault(a, 'seed'), b.sampling.seed ?? serverDefault(b, 'seed'));

/**
 * The endpoints of `/api/quality`: the catalogue and its datasets, the runs, and through the runner a run started or
 * resumed in the background, its cancel and its deletion (`quality-deleted`); the comparison of two runs and the
 * estimate of one.
 */
export const QualityHandlers = HttpApiBuilder.group(
  Api,
  'quality',
  Effect.fn(function* (handlers) {
    const runner = yield* QualityRunner;
    const runs = yield* QualityRunsRepo;
    const datasets = yield* QualityDatasets;
    const benchRuns = yield* BenchRunsRepo;
    // Taken when the routes are built: a handler then needs nothing from the request.
    const services = yield* Effect.context<Taken>();

    /** The catalogue: each dataset `cached` on the disk, else `token-required` (gated, no token), else `download`. */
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
      return { run };
    });

    /** The dataset `run` was asked from, when it is on the disk (a run that failed before reading one has no version). */
    const datasetOf = (run: QualityRun) =>
      run.datasetVersion === '' ? Effect.succeedNone : datasets.atVersion(run.benchmark, run.datasetVersion);

    /** The items of a run without their replies, with their subjects, in the dataset's order (else as written). */
    const outcomes = Effect.fn('QualityHandlers.outcomes')(function* (id: number) {
      const run = yield* found(id);
      const items = yield* runs.outcomes(id);
      const dataset = yield* datasetOf(run);
      if (Option.isNone(dataset)) return { outcomes: Arr.map(items, (item) => ({ ...item, category: null })) };
      const known = new Map(Arr.map(dataset.value.questions, (q, index) => [q.id, { index, category: q.category }]));
      // A question the dataset no longer has goes after the others, as written.
      const at = (questionId: string) => known.get(questionId)?.index ?? Number.MAX_SAFE_INTEGER;
      const order = Order.combine(
        Order.mapInput(Order.Number, (item: (typeof items)[number]) => at(item.questionId)),
        Order.mapInput(Order.Number, (item: (typeof items)[number]) => item.sample),
      );
      return {
        outcomes: Arr.map(Arr.sort(items, order), (item) => ({
          ...item,
          category: known.get(item.questionId)?.category ?? null,
        })),
      };
    });

    /** One question of a run as it was asked, with each of its samples and their replies. */
    const question = Effect.fn('QualityHandlers.question')(function* (id: number, questionId: string) {
      const run = yield* found(id);
      const samples = yield* runs.questionItems(id, questionId);
      if (!Arr.isReadonlyArrayNonEmpty(samples)) {
        return yield* QualityQuestionNotFound.make({ message: 'Question not found' });
      }
      const dataset = yield* datasetOf(run);
      const asked = Option.flatMap(dataset, (d) => Arr.findFirst(d.questions, (q) => q.id === questionId));
      return {
        question: Option.match(asked, {
          onNone: () => null,
          onSome: (q) => {
            const { choices, letters, expected } = shownChoices(q, QUALITY_CATALOGUE[run.benchmark].shuffleChoices);
            return { text: q.question, choices, letters, expected, category: q.category };
          },
        }),
        samples,
      };
    });

    /**
     * `b` against `a` on their common questions: runs of one benchmark and one prompt version only; whether they sampled
     * differently, and whether they were asked from different versions of the dataset.
     */
    const compare = Effect.fn('QualityHandlers.compare')(function* (query: QualityCompareQuery) {
      const a = yield* found(query.a);
      const b = yield* found(query.b);
      if (a.benchmark !== b.benchmark || a.promptVersion !== b.promptVersion) {
        return yield* QualityNotComparable.make({
          message: 'Runs of different benchmarks or prompts cannot be compared',
        });
      }
      // The outcomes only: a comparison never reads the replies.
      const [itemsA, itemsB] = yield* Effect.all([runs.scoredItems(a.id), runs.scoredItems(b.id)]);
      return {
        a: a.id,
        b: b.id,
        ...compareRuns(itemsA, itemsB),
        samplingDiffers: samplingDiffers(a, b),
        datasetDiffers: a.datasetVersion !== b.datasetVersion,
      };
    });

    /**
     * The estimate on the managed server that serves the chat: the newest done run of the benchmark on its model, the `tg` of
     * its newest successful speed benchmark, its slots. No server (or an external one, or one that does not answer `/props`): no model, one
     * slot.
     */
    const estimate = Effect.fn('QualityHandlers.estimate')(function* (query: QualityEstimateQuery) {
      const server = yield* snapshotOf.pipe(Effect.provideContext(services), Effect.option);
      const model = Option.flatMapNullishOr(server, (s) => s.modelPath);
      const concurrency = Option.flatMapNullishOr(server, (s) => totalSlotsOf(s.props)).pipe(Option.getOrElse(() => 1));
      const previous = Option.isSome(model)
        ? yield* Effect.map(runs.latestDone(query.benchmark, model.value), Option.getOrNull)
        : null;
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
      .handle('outcomes', ({ params }) => outcomes(params.id))
      .handle('question', ({ params }) => question(params.id, params.questionId))
      .handle('remove', ({ params }) => runner.remove(params.id))
      .handle('cancel', ({ params }) => runner.cancel(params.id))
      .handle('resume', ({ params }) => runner.resume(params.id))
      .handle('compare', ({ query }) => compare(query))
      .handle('estimate', ({ query }) => estimate(query));
  }),
);
