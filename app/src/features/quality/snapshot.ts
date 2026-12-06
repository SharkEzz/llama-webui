import { maxTokensOf, QUALITY_CATALOGUE, type QualityRun } from '@llama-webui/shared';
import { formatInt } from '@/lib/format';

/** The value at `path` of a `/props` snapshot, when it is there. */
export function at(props: Readonly<Record<string, unknown>>, path: ReadonlyArray<string>): unknown {
  let value: unknown = props;
  for (const key of path) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = Reflect.get(value, key) as unknown;
  }
  return value;
}

/** A finite number at `path` of a `/props` snapshot, else undefined. */
export const numberAt = (props: Readonly<Record<string, unknown>>, path: ReadonlyArray<string>): number | undefined => {
  const v = at(props, path);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/** The `max_tokens` the run's requests asked, and where it came from: sent, the default, or the slot's context. */
export function maxTokensText(run: Pick<QualityRun, 'benchmark' | 'sampling' | 'server'>): string {
  // As the server's `slotContextOf`: a context that is not positive is unknown.
  const nCtx = numberAt(run.server.props, ['default_generation_settings', 'n_ctx']);
  const slotContext = nCtx !== undefined && nCtx > 0 ? nCtx : null;
  const value = maxTokensOf({ benchmark: run.benchmark, sampling: run.sampling, slotContext });
  const source =
    run.sampling.maxTokens !== undefined
      ? 'sent'
      : value < QUALITY_CATALOGUE[run.benchmark].maxTokens
        ? 'slot context'
        : 'default';
  return `${formatInt(value)} (${source})`;
}
