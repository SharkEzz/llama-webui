import { Array as Arr, Schema, String as Str } from 'effect';
import { dual } from 'effect/Function';
import { DraftType, ModelKind, ModelWeights } from './models.ts';

// Hugging Face downloads: types shared by the server (HF client, download queue) and the UI.

/** A Hugging Face model repository id: `org/name` (each part starts and ends with a word character, as on the Hub). */
const SEGMENT = String.raw`\w(?:[\w.-]*\w)?`;
export const HF_REPO_RE = new RegExp(`^${SEGMENT}/${SEGMENT}$`);
/** A commit of a repository: 40 lowercase hex digits, as the Hub writes its `sha`. */
export const HF_COMMIT_RE = /^[0-9a-f]{40}$/;
const HF_HOSTS = new Set(['huggingface.co', 'www.huggingface.co', 'hf.co']);
/** First path segments that are not an `org` (site pages, other repo types). */
const NOT_ORG = new Set(['models', 'datasets', 'spaces', 'docs', 'blog', 'collections', 'papers', 'settings', 'api']);

export type HfInput =
  | { kind: 'empty' }
  | { kind: 'query'; q: string }
  /** `file`: path inside the repo (blob/resolve URL); `quant`: `org/repo:Q4_K_M` (llama.cpp `-hf` syntax). */
  | { kind: 'repo'; repo: string; file: string | null; quant: string | null };

/** A URL path segment, decoded; kept as typed if its escapes are malformed (`%2`). */
const decodePart = (p: string) => {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
};

/** A Hugging Face URL, with or without its scheme. */
const HF_URL = /^(https?:\/\/)?((www\.)?huggingface\.co|hf\.co)\//i;
const HAS_SCHEME = /^https?:\/\//i;

/** What the user typed in the download search box: a repo id, a Hugging Face URL, or a free search. */
export function parseHfInput(raw: string): HfInput {
  const s = Str.trim(raw);
  if (Str.isEmpty(s)) return { kind: 'empty' };
  const url = HF_URL.test(s) ? URL.parse(HAS_SCHEME.test(s) ? s : `https://${s}`) : null;
  if (url !== null && HF_HOSTS.has(Str.toLowerCase(url.hostname))) {
    const [org, name, kind, _rev, ...rest] = Arr.map(
      Arr.filter(Str.split(url.pathname, '/'), Str.isNonEmpty),
      decodePart,
    );
    if (org !== undefined && name !== undefined && !NOT_ORG.has(org) && HF_REPO_RE.test(`${org}/${name}`)) {
      const file = (kind === 'blob' || kind === 'resolve') && Arr.isArrayNonEmpty(rest) ? Arr.join(rest, '/') : null;
      return { kind: 'repo', repo: `${org}/${name}`, file, quant: null };
    }
    return { kind: 'query', q: s };
  }
  const [repo, quant, ...extra] = Str.split(s, ':');
  if (HF_REPO_RE.test(repo) && extra.length === 0 && (quant === undefined || /^[\w.-]+$/.test(quant)))
    return { kind: 'repo', repo, file: null, quant: quant ?? null };
  return { kind: 'query', q: s };
}

/** How the Hugging Face token was found: `HF_TOKEN`, the file written by `hf auth login`, or none. */
export const HfTokenSource = Schema.NullOr(Schema.Literals(['env', 'file']));
export type HfTokenSource = typeof HfTokenSource.Type;

export const HfStatus = Schema.Struct({
  token: HfTokenSource,
  /** Account name of the token (`whoami`); null without a token or when it could not be checked. */
  user: Schema.NullOr(Schema.String),
  /** The token was rejected by Hugging Face (401). */
  tokenInvalid: Schema.Boolean,
  /** Hugging Face endpoint (`HF_ENDPOINT`, default https://huggingface.co). */
  endpoint: Schema.String,
}).annotate({
  identifier: 'HfStatus',
  description: 'Detected Hugging Face token source, authenticated account name and configured Hub endpoint.',
});
export type HfStatus = typeof HfStatus.Type;

export const HfSearchHit = Schema.Struct({
  id: Schema.String,
  downloads: Schema.Int,
  likes: Schema.Int,
  /** ISO date. */
  lastModified: Schema.NullOr(Schema.String),
  gated: Schema.Boolean,
}).annotate({
  identifier: 'HfSearchHit',
  description: 'One GGUF repository returned by Hugging Face Hub search.',
});
export type HfSearchHit = typeof HfSearchHit.Type;

export const HfFile = Schema.Struct({
  /** Path inside the repository. */
  path: Schema.String,
  size: Schema.Int,
  /** LFS sha256; null for a non-LFS file (no check). */
  sha256: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'HfFile',
  description: 'One file in a Hugging Face repository with byte size and optional LFS SHA-256 digest.',
});
export type HfFile = typeof HfFile.Type;

/** Local state of a variant: none of its files, some of them (or a `.part`), all of them with the right size. */
export const HfPresence = Schema.Literals(['none', 'partial', 'complete']).annotate({
  identifier: 'HfPresence',
  description: 'Whether a Hugging Face variant is absent, partially downloaded (.part or subset), or complete on disk.',
});
export type HfPresence = typeof HfPresence.Type;

/** Local state of one file of a variant: in place at its size, begun (at another size, or a `.part`), or absent. */
export const HfFileState = Schema.Literals(['complete', 'begun', 'absent']).annotate({
  identifier: 'HfFileState',
  description: 'Whether one file of a Hugging Face variant is in place, begun (.part or another size), or absent.',
});
export type HfFileState = typeof HfFileState.Type;

/** A file of a variant, with what of it is on disk. */
export const HfVariantFile = Schema.Struct({
  ...HfFile.fields,
  state: HfFileState,
  /** Bytes on disk: the file's size, else its `.part`'s; 0 when absent. */
  localBytes: Schema.Int,
}).annotate({
  identifier: 'HfVariantFile',
  description: 'One file of a Hugging Face variant with its local state and the bytes already on disk.',
});
export type HfVariantFile = typeof HfVariantFile.Type;

/** A downloadable GGUF: one file, or all the shards of a split model. */
export const HfVariant = Schema.Struct({
  /** Path of its first file: identifies the variant in the repo. */
  key: Schema.String,
  /** File name without folder, shard suffix or extension. */
  name: Schema.String,
  /** Quantization read from the name (Q4_K_M, UD-Q4_K_XL, BF16…), null if none. */
  quant: Schema.NullOr(Schema.String),
  kind: ModelKind,
  /** The draft type its file name announces (`mtp-`, `dflash-`…), null for a regular model or a projector. */
  draftType: Schema.NullOr(DraftType),
  files: Schema.Array(HfVariantFile),
  totalBytes: Schema.Int,
  present: HfPresence,
}).annotate({
  identifier: 'HfVariant',
  description: 'Downloadable GGUF variant (single file or grouped shards) inside a Hugging Face repository.',
});
export type HfVariant = typeof HfVariant.Type;

export const HfRepo = Schema.Struct({
  id: Schema.String,
  /** Commit the files were listed at: downloads are pinned to it. */
  sha: Schema.String,
  gated: Schema.Boolean,
  /** Repository page (license, model card). */
  url: Schema.String,
  /** Local folder of the downloads (`<modelsDir>/<org>/<name>`). */
  dir: Schema.String,
  /** Models, smallest first. */
  variants: Schema.Array(HfVariant),
  /** Multimodal projectors (mmproj), smallest first. */
  projectors: Schema.Array(HfVariant),
  /** Draft models (mtp-, dflash-, eagle3-, dspark-), smallest first. */
  drafts: Schema.Array(HfVariant),
}).annotate({
  identifier: 'HfRepo',
  description:
    'GGUF variants, multimodal projectors and draft models listed at a pinned commit of a Hugging Face repository.',
});
export type HfRepo = typeof HfRepo.Type;

/** The KV cache of a model at `ctx` tokens (f16 K and V), as `GET /api/hf/gguf` estimates it. */
export const HfKvAt = Schema.Struct({ ctx: Schema.Int, bytes: Schema.Finite }).annotate({
  identifier: 'HfKvAt',
  description: "Estimated f16 KV cache bytes of a model at a context size, for llama-server's default slots.",
});
export type HfKvAt = typeof HfKvAt.Type;

/**
 * What the header of a GGUF variant tells (`GET /api/hf/gguf`): read from the Hub (the start of each part, by `Range`
 * requests) or, once the variant is on disk, from the files. A reply carries what the file says, so no field has an
 * input rule.
 */
export const HfGgufInfo = Schema.Struct({
  /** Where the header was read: the Hub, or the files on disk. */
  source: Schema.Literals(['hub', 'disk']),
  kind: ModelKind,
  arch: Schema.String,
  name: Schema.String,
  /** Label of general.file_type ("Q4_K_M"…), "?" when unknown. */
  quant: Schema.String,
  params: Schema.Finite,
  contextLength: Schema.Finite,
  blockCount: Schema.Finite,
  embeddingLength: Schema.Finite,
  headCount: Schema.Finite,
  /** Maximum across layers. */
  headCountKv: Schema.Finite,
  vocabSize: Schema.Finite,
  expertCount: Schema.Finite,
  expertUsedCount: Schema.Finite,
  nextnLayers: Schema.Finite,
  recurrent: Schema.Boolean,
  slidingWindow: Schema.NullOr(Schema.Finite),
  hasChatTemplate: Schema.Boolean,
  tensorCount: Schema.Int,
  weights: ModelWeights,
  /** The parallel slots the KV cache and the recurrent state are sized for: llama-server's default. */
  slots: Schema.Int,
  /**
   * The KV cache `slots` slots share (a sliding window is kept per slot) at 4k and 32k tokens and at the native context
   * (those within it), smallest first; none for a projector.
   */
  kv: Schema.Array(HfKvAt),
  /** Recurrent state of the `slots` slots (0 when not recurrent). */
  recurrentBytes: Schema.Finite,
  /**
   * Bytes of the weights llama-server leaves in the file and reads on demand with its default `--lazy-mode auto` (a
   * per-layer embedding table above 4 GiB): part of `weights.totalBytes`, in no VRAM; 0 without one.
   */
  onDemandBytes: Schema.Finite,
  /**
   * Bytes of the weights llama-server keeps in RAM whatever the offload (the token embeddings, a per-layer embedding
   * table it loads whole): part of `weights.totalBytes`, in no VRAM.
   */
  hostBytes: Schema.Finite,
}).annotate({
  identifier: 'HfGgufInfo',
  description:
    'Header metadata of a GGUF variant of a Hugging Face repository, read from the Hub by range requests or from disk, with its weights and KV cache estimate.',
});
export type HfGgufInfo = typeof HfGgufInfo.Type;

export const DownloadStatus = Schema.Literals(['queued', 'downloading', 'done', 'error', 'canceled']).annotate({
  identifier: 'DownloadStatus',
  description: 'Lifecycle state of a queued Hugging Face download item.',
});
export type DownloadStatus = typeof DownloadStatus.Type;

export const DownloadFile = Schema.Struct({ ...HfFile.fields, done: Schema.Boolean }).annotate({
  identifier: 'DownloadFile',
  description: 'One file in a download item and whether it has completed verification.',
});
export type DownloadFile = typeof DownloadFile.Type;

/** A download of the queue, as the `downloads` table holds it: no field has an input rule. */
export const DownloadItem = Schema.Struct({
  id: Schema.Int,
  repo: Schema.String,
  revision: Schema.String,
  /** Key of the variant in the repo (see HfVariant.key). */
  key: Schema.String,
  name: Schema.String,
  quant: Schema.NullOr(Schema.String),
  kind: ModelKind,
  /** Absolute destination folder (the repo's folder at the time it was queued). */
  dir: Schema.String,
  /** Files to download (those already present were left out when it was queued). */
  files: Schema.Array(DownloadFile),
  /**
   * An update: the files on disk are of another version, whatever their size. The new ones are put in place together,
   * once all of them are downloaded and checked; a cancel leaves the version on disk as it is.
   */
  replaces: Schema.Boolean,
  status: DownloadStatus,
  /** Bytes of the finished files (live progress: DownloadLive). */
  bytesDone: Schema.Int,
  totalBytes: Schema.Int,
  error: Schema.NullOr(Schema.String),
  /** Machine-readable reason of an error (`hf-gated`, `checksum-mismatch`, `disk-full`…), any string stored. */
  code: Schema.NullOr(Schema.String),
  createdAt: Schema.Int,
  finishedAt: Schema.NullOr(Schema.Int),
}).annotate({
  identifier: 'DownloadItem',
  description: 'Persisted entry of the Hugging Face download queue.',
});
export type DownloadItem = typeof DownloadItem.Type;

/** Live progress of a running download. */
export const DownloadLive = Schema.Struct({
  id: Schema.Int,
  /** `waiting`: an update downloaded and checked, put in place once the benchmark in progress ends. */
  phase: Schema.Literals(['downloading', 'verifying', 'retrying', 'waiting']),
  /** File being downloaded (path in the repo). */
  file: Schema.String,
  bytesDone: Schema.Int,
  totalBytes: Schema.Int,
  /** Smoothed throughput, bytes/s. */
  bps: Schema.Finite,
  /** `retrying`: when the next attempt starts (epoch ms). */
  retryAt: Schema.NullOr(Schema.Int),
}).annotate({
  identifier: 'DownloadLive',
  description: 'Live transfer progress for an active download.',
});
export type DownloadLive = typeof DownloadLive.Type;

/** The queue (`GET /api/downloads`): every item, and the live progress of each running one. */
export const DownloadList = Schema.Struct({
  items: Schema.Array(DownloadItem),
  live: Schema.Array(DownloadLive),
}).annotate({
  identifier: 'DownloadList',
  description: 'Current Hugging Face download queue and active transfer progress.',
});
export type DownloadList = typeof DownloadList.Type;

export const isDownloadActive = (s: DownloadStatus) => s === 'queued' || s === 'downloading';

/** A request to download variants of a repository, pinned to a commit (`POST /api/downloads`). */
export const DownloadRequest = Schema.Struct({
  repo: Schema.String.check(Schema.isPattern(HF_REPO_RE, { message: 'Repository id expected (org/name)' })),
  revision: Schema.String.check(Schema.isPattern(HF_COMMIT_RE, { message: 'Commit sha expected' })),
  /** Keys of the variants to download (HfVariant.key). */
  keys: Schema.Array(
    Schema.String.check(
      Schema.isMinLength(1, { message: 'Variant key expected' }),
      Schema.isMaxLength(1024, { message: '1024 characters at most' }),
    ),
  ).check(
    Schema.isMinLength(1, { message: 'At least one variant expected' }),
    Schema.isMaxLength(16, { message: '16 variants at most' }),
  ),
}).annotate({
  identifier: 'DownloadRequest',
  description: 'Strict request payload to queue 1–16 GGUF variants from a pinned Hugging Face commit.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type DownloadRequest = typeof DownloadRequest.Type;

export type VramFit = 'fits' | 'tight' | 'offload';

/** The share of the VRAM the weights may take and leave room for the KV cache and the compute buffers. */
export const VRAM_FIT_RATIO = 0.85;

/**
 * Rough idea of whether the weights fit in VRAM (the KV cache and compute buffers come on top): up to `VRAM_FIT_RATIO` fits,
 * up to 100% is tight, beyond that part of the model stays in RAM. Null without a GPU.
 */
export const vramFit: {
  (vramBytes: number): (bytes: number) => VramFit | null;
  (bytes: number, vramBytes: number): VramFit | null;
} = dual(2, (bytes: number, vramBytes: number): VramFit | null => {
  if (!(vramBytes > 0)) return null;
  const ratio = bytes / vramBytes;
  return ratio <= VRAM_FIT_RATIO ? 'fits' : ratio <= 1 ? 'tight' : 'offload';
});
