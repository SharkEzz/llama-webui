import {
  type DownloadItem,
  type DownloadLive,
  type HfGgufInfo,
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

/** The reference llama-server's `-hf` takes: `org/repo:QUANT`, or the repository alone without a quantization. */
export const hfReference = (repo: string, quant: string | null) => (quant ? `${repo}:${quant}` : repo);

/** A model that is neither a projector nor a draft model: the one the memory estimate is for. */
export const isRegular = (kind: ModelKind, draftType: string | null) => kind === 'model' && draftType === null;

/** A part of a queued download: written, being written (`bytes` so far), or waiting. */
export interface QueuePart {
  readonly path: string;
  readonly size: number;
  readonly state: 'done' | 'current' | 'waiting';
  readonly bytes: number;
}

/**
 * The parts of a queue item and where each stands: done, the one the live progress is on (its bytes: the item's
 * minus the parts done, within its size), or waiting. A finished item has every part done.
 */
export function queueParts(item: DownloadItem, live: DownloadLive | null): ReadonlyArray<QueuePart> {
  const doneBytes = item.files.reduce((sum, f) => sum + (f.done ? f.size : 0), 0);
  return item.files.map((f): QueuePart => {
    if (f.done || item.status === 'done') return { path: f.path, size: f.size, state: 'done', bytes: f.size };
    if (live !== null && live.file === f.path) {
      const bytes = Math.min(f.size, Math.max(0, live.bytesDone - doneBytes));
      return { path: f.path, size: f.size, state: 'current', bytes };
    }
    return { path: f.path, size: f.size, state: 'waiting', bytes: 0 };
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

/** The weights plus the f16 KV cache (and the recurrent state) at each context the server measured. */
export const memoryRows = (info: HfGgufInfo, vramBytes: number): ReadonlyArray<MemoryRow> =>
  info.kv.map(({ ctx, bytes }) => {
    const totalBytes = info.weights.totalBytes + bytes + info.recurrentBytes;
    return { ctx, kvBytes: bytes, totalBytes, fit: vramFit(totalBytes, vramBytes) };
  });
