import {
  type QualityBenchmark,
  type QualityBenchmarkEntry,
  type QualityEstimate,
  type QualityRun,
  type QualityRunRequest,
  type QualitySamples,
  type QualitySampling,
  MAX_CONCURRENCY,
  MAX_TEMPERATURE,
} from '@llama-webui/shared';
import { formatDuration, formatInt, plural } from '@/lib/format';

/** The Advanced settings as typed: an empty field leaves the server's value. */
export interface AdvancedFields {
  readonly concurrency: string;
  readonly maxTokens: string;
  readonly temperature: string;
  readonly seed: string;
}

export const EMPTY_ADVANCED: AdvancedFields = { concurrency: '', maxTokens: '', temperature: '', seed: '' };

export interface QualityFormValues {
  readonly benchmark: QualityBenchmark;
  readonly size: number;
  readonly samples: QualitySamples;
  readonly advanced: AdvancedFields;
}

/** The fields in the order of the form: the first wrong one is the one reported. */
const FIELDS: ReadonlyArray<keyof AdvancedFields> = ['concurrency', 'maxTokens', 'temperature', 'seed'];

type Parsed = { readonly value: number | undefined } | { readonly error: string };

/** A typed number that `ok` accepts, undefined when empty, else `error`. */
function parse(text: string, ok: (n: number) => boolean, error: string): Parsed {
  const trimmed = text.trim();
  if (trimmed === '') return { value: undefined };
  const n = Number(trimmed);
  return Number.isFinite(n) && ok(n) ? { value: n } : { error };
}

/** The body of a start, or the first field that cannot go in it with why. */
export function requestOf(
  form: QualityFormValues,
): { request: QualityRunRequest } | { field: keyof AdvancedFields; error: string } {
  const fields = {
    concurrency: parse(
      form.advanced.concurrency,
      (n) => Number.isInteger(n) && n >= 1 && n <= MAX_CONCURRENCY,
      `Between 1 and ${MAX_CONCURRENCY}`,
    ),
    maxTokens: parse(form.advanced.maxTokens, (n) => Number.isInteger(n) && n >= 1, 'A whole number, at least 1'),
    temperature: parse(
      form.advanced.temperature,
      (n) => n >= 0 && n <= MAX_TEMPERATURE,
      `Between 0 and ${MAX_TEMPERATURE}`,
    ),
    seed: parse(form.advanced.seed, Number.isInteger, 'A whole number'),
  };
  for (const field of FIELDS) {
    const parsed = fields[field];
    if ('error' in parsed) return { field, error: parsed.error };
  }
  const value = (p: Parsed) => ('value' in p ? p.value : undefined);
  const concurrency = value(fields.concurrency);
  const maxTokens = value(fields.maxTokens);
  const temperature = value(fields.temperature);
  const seed = value(fields.seed);
  const sampling: QualitySampling = {
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(seed === undefined ? {} : { seed }),
  };
  return {
    request: {
      benchmark: form.benchmark,
      size: form.size,
      samples: form.samples,
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(Object.keys(sampling).length === 0 ? {} : { sampling }),
    },
  };
}

/** Why Start is off, or null: no server to ask, or an external one, a run that holds it, a dataset that cannot be read. */
export function startBlocker(state: {
  readonly serving: boolean;
  /** The server was started outside llama-webui: its configuration is not known. */
  readonly external: boolean;
  readonly entry: QualityBenchmarkEntry | undefined;
  readonly qualityRunning: boolean;
  readonly benchRunning: boolean;
}): string | null {
  if (!state.serving) return 'Start a server to run a benchmark.';
  if (state.external) return 'An external server cannot be measured: stop it, then start a profile.';
  if (state.qualityRunning) return 'A quality run is in progress.';
  if (state.benchRunning) return 'A speed benchmark is running.';
  if (state.entry?.dataset === 'token-required') return `${state.entry.label} needs a Hugging Face token.`;
  return null;
}

/** “200 requests · about 14 min”, or why there is no duration yet. */
export function estimateText(estimate: QualityEstimate): string {
  const requests = `${formatInt(estimate.requests)} ${plural(estimate.requests, 'request')}`;
  if (estimate.seconds === null) return `${requests} · no estimate yet (run a benchmark once)`;
  if (estimate.seconds < 60) return `${requests} · under a minute`;
  // Rounded to the minute: an estimate is not precise to the second.
  const minutes = Math.round(estimate.seconds / 60);
  return `${requests} · about ${formatDuration(minutes * 60_000).replace(/ 00 s$/, '')}`;
}

/** The comparison page of two runs, the older as A. */
export function compareHref(runs: ReadonlyArray<Pick<QualityRun, 'id' | 'createdAt'>>): string {
  const [a, b] = runs.toSorted((x, y) => x.createdAt - y.createdAt || x.id - y.id);
  return `/quality/compare?a=${a?.id ?? ''}&b=${b?.id ?? ''}`;
}
