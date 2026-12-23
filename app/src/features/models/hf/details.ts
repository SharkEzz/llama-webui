import {
  type DownloadItem,
  type DownloadLive,
  type HfGgufInfo,
  type HfVariant,
  type ModelKind,
  type VramFit,
  vramFit,
} from '@llama-webui/shared';

/** The commit as the panels show it: its first 12 hex digits. */
export const shortSha = (sha: string) => sha.slice(0, 12);

/** The last segment of a path in the repository. */
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The page of a file of the repository on Hugging Face, at the commit (`<repoUrl>/blob/<sha>/<path>`). */
export const hubFileUrl = (repoUrl: string, revision: string, path: string) =>
  `${repoUrl}/blob/${revision}/${path.split('/').map(encodeURIComponent).join('/')}`;

/** A model that is neither a projector nor a draft model: the one the memory estimate is for. */
export const isRegular = (kind: ModelKind, draftType: string | null) => kind === 'model' && draftType === null;

/**
 * The reference llama-server's `-hf` takes: `org/repo:QUANT`, or the repository alone without a quantization. Null for
 * a projector or a draft model: `-hf` only looks for the tag among the regular models, and would load another file.
 */
export const hfReference = (repo: string, v: Pick<HfVariant, 'quant' | 'kind' | 'draftType'>): string | null =>
  !isRegular(v.kind, v.draftType) ? null : v.quant ? `${repo}:${v.quant}` : repo;

/**
 * A part of a queued download: written, being written (`bytes` so far), waiting, `staged` (a part of an update,
 * complete beside the version it will replace), or `missing`: the item ended without it.
 */
export interface QueuePart {
  readonly path: string;
  readonly size: number;
  readonly state: 'done' | 'staged' | 'current' | 'waiting' | 'missing';
  readonly bytes: number;
}

/**
 * The parts of a queue item and where each stands: done, the one the live progress is on (its bytes: the item's
 * minus the parts done, within its size), or waiting. A finished item has every part done; a failed one keeps those
 * written and misses the others; a canceled one misses them all (the server deletes what it wrote, and trusts none on a
 * retry). The parts of an update are put in place together at its end: until then, those before the live one are
 * `staged`.
 */
export function queueParts(item: DownloadItem, live: DownloadLive | null): ReadonlyArray<QueuePart> {
  const at = item.files.findIndex((f) => f.path === live?.file);
  const staged = (index: number) => item.replaces && live !== null && (index < at || live.phase === 'waiting');
  const doneBytes = item.files.reduce((sum, f, index) => sum + (f.done || staged(index) ? f.size : 0), 0);
  return item.files.map((f, index): QueuePart => {
    if (item.status === 'canceled') return { path: f.path, size: f.size, state: 'missing', bytes: 0 };
    if (f.done || item.status === 'done') return { path: f.path, size: f.size, state: 'done', bytes: f.size };
    if (staged(index)) return { path: f.path, size: f.size, state: 'staged', bytes: f.size };
    if (live !== null && live.file === f.path) {
      const bytes = Math.min(f.size, Math.max(0, live.bytesDone - doneBytes));
      return { path: f.path, size: f.size, state: 'current', bytes };
    }
    return { path: f.path, size: f.size, state: item.status === 'error' ? 'missing' : 'waiting', bytes: 0 };
  });
}

/** One line of the memory estimate: the weights and the KV cache at a context, and whether they fit in VRAM. */
export interface MemoryRow {
  readonly ctx: number;
  readonly kvBytes: number;
  readonly totalBytes: number;
  /** Null without a GPU. */
  readonly fit: VramFit | null;
}

/**
 * The weights a full offload puts in VRAM: all of them but the table llama-server reads on demand from the file and
 * those it keeps in RAM (the token embeddings).
 */
export const offloadedWeightsBytes = (info: HfGgufInfo): number =>
  info.weights.totalBytes - info.onDemandBytes - info.hostBytes;

/**
 * The weights a full offload puts in VRAM plus the f16 KV cache (and the recurrent state) at each context the server
 * measured: a table read on demand from the file and the weights kept in RAM are in no total.
 */
export const memoryRows = (info: HfGgufInfo, vramBytes: number): ReadonlyArray<MemoryRow> =>
  info.kv.map(({ ctx, bytes }) => {
    const totalBytes = offloadedWeightsBytes(info) + bytes + info.recurrentBytes;
    return { ctx, kvBytes: bytes, totalBytes, fit: vramFit(totalBytes, vramBytes) };
  });
