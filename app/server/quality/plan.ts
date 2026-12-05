import { QUALITY_CATALOGUE, type QualityBenchmark, type QualitySamplingStored } from '@llama-webui/shared';
import { Array as Arr, Option, Predicate, Record as Rec, String as Str } from 'effect';
import { dual } from 'effect/Function';
import type { McqQuestion } from './QualityDatasets.ts';

/** The most of a reply an item stores, in bytes of UTF-8: the rest is cut (the grade reads the whole reply). */
export const CONTENT_LIMIT = 8 * 1024;

/** One sample of one question to ask. */
export interface PlannedItem {
  readonly question: McqQuestion;
  readonly sample: number;
}

/** The key of an item in a run: its question and its sample. */
export const itemKey = (item: { readonly questionId: string; readonly sample: number }): string =>
  `${item.sample}:${item.questionId}`;

/**
 * The items a run asks, sample by sample (every question's first sample before any second one, so a run stopped early
 * covers the most questions), without the ones in `kept` (stored already, not in error).
 */
export const itemPlan = (options: {
  readonly questions: ReadonlyArray<McqQuestion>;
  readonly samples: number;
  readonly kept: ReadonlySet<string>;
}): ReadonlyArray<PlannedItem> =>
  Arr.flatMap(
    Arr.makeBy(options.samples, (sample) => sample),
    (sample) =>
      Arr.map(
        Arr.filter(options.questions, (question) => !options.kept.has(itemKey({ questionId: question.id, sample }))),
        (question) => ({ question, sample }),
      ),
  );

/** A number of `/props`' snapshot at `path`, when it is a positive integer. */
const positiveAt = (props: Readonly<Record<string, unknown>>, path: ReadonlyArray<string>): number | null => {
  let value: unknown = props;
  for (const key of path) {
    value = Predicate.isObject(value) && !Arr.isArray(value) ? Option.getOrUndefined(Rec.get(value, key)) : undefined;
  }
  return Predicate.isNumber(value) && Number.isInteger(value) && value > 0 ? value : null;
};

/** The slots of the server (`total_slots` of `/props`), when it says. */
export const totalSlotsOf = (props: Readonly<Record<string, unknown>>): number | null =>
  positiveAt(props, ['total_slots']);

/** The context of a slot (`default_generation_settings.n_ctx` of `/props`), when it says. */
export const slotContextOf = (props: Readonly<Record<string, unknown>>): number | null =>
  positiveAt(props, ['default_generation_settings', 'n_ctx']);

/**
 * The `max_tokens` of every request: the run's setting, else the benchmark's default capped by the slot's context when
 * it is known (a reply that loops ends `truncated`).
 */
export const maxTokensOf = (options: {
  readonly benchmark: QualityBenchmark;
  readonly sampling: QualitySamplingStored;
  readonly slotContext: number | null;
}): number => {
  if (options.sampling.maxTokens !== undefined) return options.sampling.maxTokens;
  const benchmarkDefault = QUALITY_CATALOGUE[options.benchmark].maxTokens;
  return options.slotContext === null ? benchmarkDefault : Math.min(benchmarkDefault, options.slotContext);
};

/** The body of one streamed request: the prompt as the user's message, `temperature` and `seed` only when set. */
export const requestBody = (options: {
  readonly prompt: string;
  readonly maxTokens: number;
  readonly sampling: QualitySamplingStored;
}): Readonly<Record<string, unknown>> => ({
  messages: [{ role: 'user', content: options.prompt }],
  stream: true,
  max_tokens: options.maxTokens,
  ...(options.sampling.temperature === undefined ? {} : { temperature: options.sampling.temperature }),
  ...(options.sampling.seed === undefined ? {} : { seed: options.sampling.seed }),
});

/** `content` cut to `limit` bytes of UTF-8 (`CONTENT_LIMIT` for an item), never inside a character. */
export const cutContent: {
  (limit: number): (content: string) => string;
  (content: string, limit: number): string;
} = dual(2, (content: string, limit: number): string => {
  let bytes = 0;
  let end = 0;
  for (const char of content) {
    const code = Option.getOrElse(Str.codePointAt(0)(char), () => 0);
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > limit) break;
    bytes += size;
    end += char.length;
  }
  return Str.slice(0, end)(content);
});

/**
 * The time the rest of a run should take: the pace of the items finished since it (re)started, `elapsedMs` for
 * `finished` of them, applied to the `remaining` ones; null before the first one.
 */
export const etaOf = (options: {
  readonly elapsedMs: number;
  readonly finished: number;
  readonly remaining: number;
}): number | null =>
  options.finished <= 0 ? null : Math.round((options.elapsedMs / options.finished) * Math.max(0, options.remaining));
