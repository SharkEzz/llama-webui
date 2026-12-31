import { parseGgufShardFilename } from '@huggingface/gguf';
import { fmtBytes } from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, Order, Predicate, Schema, String as Str } from 'effect';
import { fileTypeName } from './ggml.ts';
import { tensorBytes } from './sizes.ts';

export interface TensorInfo {
  readonly name: string;
  readonly shape: ReadonlyArray<number>;
  readonly dtype: number;
  readonly offset: number;
  readonly bytes: number;
}

/** What a layer of DeepSeek-V4 caches besides its window: keys alone, one for `ratio` tokens. */
export interface BlockKeys {
  readonly ratio: number;
  /** Elements of a key, with that of the indexer beside it. */
  readonly width: number;
  /** f32 elements each sequence keeps while it compresses the next key. */
  readonly state: number;
}

export interface ModelInfo {
  readonly path: string;
  /** "mmproj" for a multimodal projector (general.type = mmproj or clip architecture). */
  readonly kind: 'model' | 'mmproj';
  /** The header carries a chat template (tokenizer.chat_template). */
  readonly hasChatTemplate: boolean;
  /** Every part of the model (one, or the shards in order). */
  readonly files: ReadonlyArray<string>;
  /** Sum of the parts' sizes. */
  readonly fileBytes: number;
  readonly arch: string;
  readonly name: string;
  /** Label of general.file_type ("Q4_K_M", "IQ3_S"…), "?" when unknown. */
  readonly quant: string;
  readonly params: number;
  readonly blockCount: number;
  readonly embeddingLength: number;
  /** The most attention heads of a layer. */
  readonly headCount: number;
  /** One value per layer (a scalar is repeated). */
  readonly headCounts: ReadonlyArray<number>;
  /** One value per layer (a scalar is repeated). */
  readonly headCountKv: ReadonlyArray<number>;
  readonly keyLength: number;
  readonly valueLength: number;
  /** Those of the sliding-window layers, when the header gives them others (`key_length_swa`); the same without. */
  readonly keyLengthSwa: number;
  readonly valueLengthSwa: number;
  readonly contextLength: number;
  readonly vocabSize: number;
  /** 0 when dense. */
  readonly expertCount: number;
  readonly expertUsedCount: number;
  readonly fullAttentionInterval: number | null;
  readonly slidingWindow: number | null;
  /**
   * One flag per layer: its KV cache holds the sliding window, not the whole context. As the header lists them, else
   * by its period, else by the period llama.cpp gives the architecture (`SWA_PERIODS`); all false without a window.
   */
  readonly swaLayers: ReadonlyArray<boolean>;
  /**
   * One flag per layer: it reads the KV cache of an earlier layer and has none of its own. The header gives the source
   * of each layer (`kv_source_map`), or how many of the last ones share (`shared_kv_layers`).
   */
  readonly sharedKvLayers: ReadonlyArray<boolean>;
  readonly nextnLayers: number;
  /** A `blk.*.ssm_*` or `*linear_attn*` tensor exists. */
  readonly recurrent: boolean;
  /**
   * One flag per layer: it is recurrent (a state per sequence, no KV cache). As the header lists them, else by the
   * full-attention interval, else the layers that hold a recurrent tensor; all false when not recurrent, and for the
   * MTP layers.
   */
  readonly recurrentLayers: ReadonlyArray<boolean>;
  /** The R and S states of the recurrent layers for one sequence, in f32 (`recurrentStateFloats`); 0 when not recurrent. */
  readonly ssmStateBytesPerSeq: number;
  /**
   * Elements per cell of the indexer's key cache that each attention layer of a sparse-attention model holds besides
   * its own (`INDEXER_ROWS`); 0 without one.
   */
  readonly indexerWidth: number;
  /** Tokens per key the indexer searches: 1 for raw keys, the ratio of pooled ones; 0 without an indexer (`INDEXER_ROWS`). */
  readonly indexerPool: number;
  /**
   * DeepSeek-V4 and V4.1: the compressed keys of each layer, null for a layer that caches its window alone. Null for
   * another model.
   */
  readonly blockKeys: ReadonlyArray<BlockKeys | null> | null;
  /** f32 elements per token that the widest feed-forward block holds at once (`feedForwardFloats`). */
  readonly feedForwardFloats: number;
  /** Residual streams of a model with hyper-connections (`hyper_connection.count`); 1 without. */
  readonly streams: number;
  readonly tensors: ReadonlyArray<TensorInfo>;
}

/** Why a GGUF could not be read: `file not found: <path>`, `permission denied: <path>`, `unreadable GGUF: …`. */
export class ModelReadError extends Schema.TaggedError<ModelReadError, { readonly ModelReadError: unique symbol }>()(
  'ModelReadError',
  { message: Schema.String },
) {}

/** The header of a part, read key by key (`field`). */
type Metadata = object;

/** The value of `key` in the header, `undefined` when absent. */
const field = (meta: Metadata, key: string): unknown => (Predicate.hasProperty(meta, key) ? meta[key] : undefined);

/** A text field of the header (a string by the GGUF spec; a number written in its place as text), else `missing`. */
const textField = (meta: Metadata, key: string, missing: string): string => {
  const v = field(meta, key);
  return Predicate.isString(v) || Predicate.isNumber(v) || Predicate.isBigInt(v) || Predicate.isBoolean(v)
    ? String(v)
    : missing;
};

/** What `@huggingface/gguf` parsed of one part. */
export interface ParsedShard {
  readonly metadata: Metadata;
  readonly tensorInfos: ReadonlyArray<{
    readonly name: string;
    readonly shape: ReadonlyArray<bigint>;
    readonly dtype: number;
    readonly offset: bigint;
  }>;
  readonly tensorDataOffset: bigint;
}

/** `f` of 0 to `n - 1` (none when `n` is below 1, unlike `Arr.makeBy`). */
const times = <A>(n: number, f: (i: number) => A): Array<A> => (n >= 1 ? Arr.makeBy(n, f) : []);

const RECURRENT = /^blk\.(\d+)\.(ssm_|.*linear_attn)/;

/** A sliding-window period: one full-attention layer per `period` layers, the last of each, or the first (`denseFirst`). */
export interface SwaPeriod {
  readonly period: number;
  readonly denseFirst?: true;
}

/**
 * The period llama.cpp gives an architecture whose header writes none (`load_swa_pattern` of its `src/models/*.cpp`,
 * read at 4943bdb97). phi3, moshi and glm-loop have the key and no sliding-window layer (a period of 1); every layer
 * of deepseek4 and of a dflash draft for it, and every attention layer of lfm2, is one (0). Not counted: the cache
 * glm-loop adds for each layer it runs twice. `scripts/ci/llama-tables.ts` compares this table, and the others copied
 * here, with llama.cpp every week.
 */
export const SWA_PERIODS: Readonly<Record<string, SwaPeriod>> = {
  afmoe: { period: 4 },
  cohere2: { period: 4 },
  cohere2moe: { period: 4, denseFirst: true },
  deepseek4: { period: 0 },
  deepseek41: { period: 0 },
  dflash: { period: 0 },
  ergo: { period: 4 },
  'exaone-moe': { period: 4 },
  exaone4: { period: 4 },
  'gemma-embedding': { period: 6 },
  'gemma-embedding2': { period: 6 },
  gemma2: { period: 2 },
  gemma3: { period: 6 },
  gemma3n: { period: 5 },
  'glm-loop': { period: 1 },
  'gpt-oss': { period: 2 },
  laguna: { period: 4, denseFirst: true },
  lfm2: { period: 0 },
  limite: { period: 4 },
  llama4: { period: 4 },
  mellum: { period: 4 },
  'modern-bert': { period: 3, denseFirst: true },
  moshi: { period: 1 },
  'muse-glimmer': { period: 4 },
  olmo2: { period: 4 },
  phi3: { period: 1 },
  plamo3: { period: 8 },
  quark: { period: 4 },
  ricursive: { period: 5 },
  smallthinker: { period: 4, denseFirst: true },
};
/** The period of an architecture that is not in `SWA_PERIODS`: gemma3's, the most common. */
const SWA_PERIOD_DEFAULT: SwaPeriod = { period: 6 };

/** llama.cpp's `set_swa_pattern`: layer `i` is a sliding-window one (every layer for a period of 0). */
const inWindowPeriod = ({ period, denseFirst }: SwaPeriod, i: number): boolean =>
  period === 0 || (denseFirst === true ? i % period !== 0 : i % period < period - 1);

/**
 * Rows of the indexer's key cache per key (`llama-memory-hybrid-idx.cpp`): qwen4exp keeps the pooled key beside the
 * raw one when it compresses, nemochonk the raw key alone. The two architectures whose loads were measured: the
 * indexer of another one is not counted.
 */
export const INDEXER_ROWS: Readonly<Record<string, { readonly raw: number; readonly pooled: number }>> = {
  qwen4exp: { raw: 1, pooled: 2 },
  nemochonk: { raw: 1, pooled: 1 },
};

/** The architectures with the cache of DeepSeek-V4. */
export const BLOCK_KEY_ARCHS = ['deepseek4', 'deepseek41'] as const;

/**
 * The compressed keys of DeepSeek-V4 (`llama-kv-cache-dsv4.cpp`): a layer compresses 4 tokens or 128 into a key, by its
 * ratio in the header, and keeps an indexer's key beside those of ratio 4. V4.1 compresses 2 or none, keeps the
 * indexer's key in every one, and only for the layers the others read (`kv_source_layers`). Not counted: the copies a
 * V4.1 split between cards keeps of a layer that is on another one.
 */
const blockKeysOf = (options: {
  readonly arch: string;
  readonly layers: number;
  readonly ratios: ReadonlyArray<number>;
  /** Elements of a layer's keys, all heads together, and of the indexer's. */
  readonly key: number;
  readonly indexer: number;
  readonly sources: ReadonlyArray<number>;
}): ReadonlyArray<BlockKeys | null> | null => {
  const { arch, layers, ratios, key, indexer, sources } = options;
  if (!Arr.some(BLOCK_KEY_ARCHS, (known) => known === arch)) return null;
  return times(layers, (i) => {
    const ratio = ratios[i] ?? 0;
    if (ratio === 0) return null;
    if (arch === 'deepseek41')
      return Arr.contains(sources, i) ? { ratio, width: key + indexer, state: 2 * ratio * key } : null;
    // Ratio 4: the blocks overlap, so the state holds two of them, twice as wide.
    return ratio === 4
      ? { ratio, width: key + indexer, state: 2 * 8 * 2 * (key + indexer) }
      : { ratio, width: key, state: 2 * ratio * key };
  });
};

/** Householder reflections of a recurrent layer, fixed by the architecture (`ssm_householder_count`). */
export const HOUSEHOLDERS: Readonly<Record<string, number>> = { nemochonk: 3 };

/** The sizes of a recurrent layer's state, as the header's `ssm.*` keys give them. */
interface SsmSizes {
  readonly inner: number;
  readonly state: number;
  readonly conv: number;
  readonly groups: number;
}

/**
 * f32 elements of the state one recurrent layer keeps per sequence: S plus R (the convolution history), as
 * `n_embd_s` and `n_embd_r` of llama.cpp's `llama-hparams.cpp` size them for a Mamba-like layer, with or without
 * Householder reflections. Not counted: the PLE history of qwen4exp (1 MiB for 4 sequences on Qwen4 35B).
 */
const recurrentStateFloats = (arch: string, { inner, state, conv, groups }: SsmSizes): number => {
  const history = Math.max(0, conv - 1);
  const q = groups * state;
  const reflections = HOUSEHOLDERS[arch] ?? 0;
  return reflections > 0
    ? state * state * groups + history * (q + reflections * (q + inner))
    : state * inner + history * (inner + 2 * q);
};

/** A number or a bigint of the metadata, as a number. */
const numberOf = (v: unknown): Option.Option<number> =>
  Predicate.isNumber(v) ? Option.some(v) : Predicate.isBigInt(v) ? Option.some(Number(v)) : Option.none();

/** The flags of an array of the header (booleans, or numbers), one per layer, false past its end. */
const layerFlags = (raw: ReadonlyArray<unknown>, layers: number): Array<boolean> =>
  times(layers, (i) => raw[i] === true || Option.exists(numberOf(raw[i]), (n) => n !== 0));

const num = (meta: Metadata, key: string, fallback: number): number =>
  Option.getOrElse(numberOf(field(meta, key)), () => fallback);

/** A key the header gives as one number for every layer, or as a list of one per layer; `missing` without it. */
const perLayer = (raw: unknown, layers: number, missing: (layer: number) => number): Array<number> =>
  Arr.isArray(raw)
    ? Arr.map(raw, (v) => Option.getOrElse(numberOf(v), () => 0))
    : times(layers, (i) => Option.getOrElse(numberOf(raw), () => missing(i)));

const most = (values: ReadonlyArray<number>): number => Arr.reduce(values, 0, Num.max);

const numOrNull = (meta: Metadata, key: string): number | null => Option.getOrNull(numberOf(field(meta, key)));

/** The architecture the header names, `?` without one: the prefix of its keys. */
const archOf = (meta: Metadata): string => textField(meta, 'general.architecture', '?');

/** The metadata of a model: its first part's. */
const metadataOf = (shards: ReadonlyArray<ParsedShard>): Metadata =>
  Option.match(Arr.head(shards), { onNone: () => ({}), onSome: (s) => s.metadata });

const blockCountOf = (meta: Metadata): number => num(meta, `${archOf(meta)}.block_count`, 0);

/** The most layers a header may announce: 8 times what llama.cpp loads (`LLAMA_MAX_LAYERS`, 512). */
const MAX_BLOCK_COUNT = 4096;

/** Why a part of `size` bytes is not whole, as an interrupted copy leaves it; none when nothing says so. */
const truncation = (shard: ParsedShard, size: number): Option.Option<string> => {
  // The header itself is cut: what is read past the end of the file is zeros.
  if (Arr.some(shard.tensorInfos, (t) => t.name === '')) return Option.some('truncated file (a tensor has no name)');
  const last = Arr.reduce(shard.tensorInfos, 0n, (far, t) => (t.offset > far ? t.offset : far));
  const start = Number(shard.tensorDataOffset + last);
  return Arr.isReadonlyArrayNonEmpty(shard.tensorInfos) && start > size
    ? Option.some(`truncated file (${fmtBytes(size)}, and its last tensor starts at ${fmtBytes(start)})`)
    : Option.none();
};

/**
 * Pure: why the parts of a model, of `fileSizes` bytes each, must not go to `parseModel`; none when they may. The block
 * count is any number the file holds, and what is computed from it has one entry per layer: one of 4 billion would
 * exhaust the memory of the server. A truncated part gives tensors of a negative size. One cut inside its last tensor
 * is not seen.
 */
export const headerIssue = (options: {
  readonly shards: ReadonlyArray<ParsedShard>;
  readonly fileSizes: ReadonlyArray<number>;
}): Option.Option<string> => {
  const { shards, fileSizes } = options;
  const blockCount = blockCountOf(metadataOf(shards));
  if (blockCount > MAX_BLOCK_COUNT) return Option.some(`implausible block count ${blockCount}`);
  return Arr.findFirst(Arr.zip(shards, fileSizes), ([shard, size]) => truncation(shard, size));
};

/**
 * Many GGUFs (qwen35 among them) carry no `<arch>.vocab_size`: llama.cpp takes the tokenizer's token list,
 * else the output (or tied embedding) tensor's second dimension tells it.
 */
const vocabOf = (meta: Metadata, arch: string, tensors: ReadonlyArray<TensorInfo>): number => {
  const explicit = numOrNull(meta, `${arch}.vocab_size`);
  if (explicit !== null && explicit > 0) return explicit;
  const tokens = field(meta, 'tokenizer.ggml.tokens');
  if (Arr.isArray(tokens) && Arr.isReadonlyArrayNonEmpty(tokens)) return tokens.length;
  const named = (name: string) => Arr.findFirst(tensors, (x) => x.name === name);
  return Option.orElse(named('output.weight'), () => named('token_embd.weight')).pipe(
    Option.flatMap((t) => Arr.get(t.shape, 1)),
    Option.getOrElse(() => 0),
  );
};

const FFN_DOWN = /^blk\.\d+\.ffn_down\.weight$/;
const FFN_EXPERTS = /^(blk\.\d+)\.ffn_\w+_(?:ch)?exps\.weight$/;
/** Feed-forward width over embedding width, for a header that does not give it and whose tensors do not tell it. */
const FFN_RATIO = 4;

/**
 * f32 elements per token that the widest feed-forward block holds at once, which sizes the compute buffers at a small
 * context: a dense block, the gate, the up projection and their product; an expert block, the output of each of its
 * tensors for every expert used. Without either, a dense block of `width`.
 */
const feedForwardFloats = (
  tensors: ReadonlyArray<TensorInfo>,
  { width, used }: { readonly width: number; readonly used: number },
): number => {
  let dense = 0;
  const experts = new Map<string, number>();
  for (const t of tensors) {
    if (FFN_DOWN.test(t.name)) dense = Math.max(dense, t.shape[0] ?? 0);
    const block = FFN_EXPERTS.exec(t.name)?.[1];
    if (block !== undefined) experts.set(block, (experts.get(block) ?? 0) + (t.shape[1] ?? 0));
  }
  const widest = Math.max(3 * dense, used * Arr.reduce(experts.values(), 0, Num.max));
  return widest > 0 ? widest : 3 * width;
};

const byOffset = Order.mapInput(Order.BigInt, (t: ParsedShard['tensorInfos'][number]) => t.offset);

/** What a model is assembled from. */
export interface ParseModelOptions {
  readonly path: string;
  /** The parts in order; the first holds the metadata. */
  readonly shards: ReadonlyArray<ParsedShard>;
  /** The size of each part, in the same order. */
  readonly fileSizes: ReadonlyArray<number>;
  readonly parameterCount: number;
}

/** Pure: assembles a model from its parsed parts (which `headerIssue` accepts) and the parts' sizes. */
export const parseModel = ({
  path,
  shards,
  fileSizes,
  parameterCount,
}: ParseModelOptions): Omit<ModelInfo, 'files'> => {
  const meta = metadataOf(shards);
  const arch = archOf(meta);
  const k = (name: string) => `${arch}.${name}`;
  const tensors = Arr.flatten(
    Arr.map(shards, (s, i) => {
      const infos = Arr.sort(s.tensorInfos, byOffset);
      const bytes = tensorBytes(
        Arr.map(infos, (t) => ({ offset: Number(t.offset) })),
        Number(s.tensorDataOffset),
        Option.getOrElse(Arr.get(fileSizes, i), () => 0),
      );
      return Arr.map(infos, (t, j): TensorInfo => ({
        name: t.name,
        shape: Arr.map(t.shape, Number),
        dtype: t.dtype,
        offset: Number(t.offset),
        bytes: bytes[j]!,
      }));
    }),
  );
  const blockCount = blockCountOf(meta);
  const embeddingLength = num(meta, k('embedding_length'), 0);
  const headCounts = perLayer(field(meta, k('attention.head_count')), blockCount, () => 1);
  const headCount = most(headCounts) || 1;
  const headCountKv = perLayer(
    field(meta, k('attention.head_count_kv')),
    blockCount,
    (i) => headCounts[i] ?? headCount,
  );
  // llama.cpp divides by the heads of the first layer (`n_head()`).
  const headDim = Math.floor(embeddingLength / (headCounts[0] || headCount));
  const ffnWidth = most(perLayer(field(meta, k('feed_forward_length')), 1, () => 0)) || FFN_RATIO * embeddingLength;
  const ftype = numOrNull(meta, 'general.file_type');
  const quant = ftype !== null ? (fileTypeName(ftype) ?? '?') : '?';
  const withState = new Set(
    Arr.flatMap(tensors, (t) =>
      Option.toArray(Option.fromNullishOr(RECURRENT.exec(t.name)).pipe(Option.map((m) => Number(m[1])))),
    ),
  );
  const recurrent = withState.size > 0;
  const nextnLayers = num(meta, k('nextn_predict_layers'), 0);
  const fullAttentionInterval = numOrNull(meta, k('full_attention_interval'));
  const listed = field(meta, k('attention.recurrent_layers'));
  const recurrentLayers = times(blockCount, (i) => {
    if (!recurrent || i >= blockCount - nextnLayers) return false;
    if (Arr.isArray(listed)) return layerFlags(listed, blockCount)[i] === true;
    if (fullAttentionInterval !== null && fullAttentionInterval !== 0) return (i + 1) % fullAttentionInterval !== 0;
    return withState.has(i);
  });
  const stateFloats = recurrentStateFloats(arch, {
    inner: num(meta, k('ssm.inner_size'), 0),
    state: num(meta, k('ssm.state_size'), 0),
    conv: num(meta, k('ssm.conv_kernel'), 0),
    groups: num(meta, k('ssm.group_count'), 0),
  });
  const slidingWindow = numOrNull(meta, k('attention.sliding_window'));
  const pattern = field(meta, k('attention.sliding_window_pattern'));
  const known = SWA_PERIODS[arch] ?? SWA_PERIOD_DEFAULT;
  const period: SwaPeriod = Option.match(numberOf(pattern), {
    onNone: () => known,
    onSome: (written) => ({ ...known, period: written }),
  });
  const swaLayers =
    slidingWindow === null || slidingWindow <= 0
      ? times(blockCount, () => false)
      : Arr.isArray(pattern)
        ? layerFlags(pattern, blockCount)
        : times(blockCount, (i) => inWindowPeriod(period, i));
  const kvSources = field(meta, k('attention.kv_source_map'));
  const ownKv = blockCount - num(meta, k('attention.shared_kv_layers'), 0);
  const sharedKvLayers = times(blockCount, (i) =>
    Arr.isArray(kvSources) ? i < kvSources.length && Number(kvSources[i]) !== i : i >= ownKv,
  );
  const keyLength = num(meta, k('attention.key_length'), headDim);
  const valueLength = num(meta, k('attention.value_length'), headDim);
  const indexerKey = num(meta, k('attention.indexer.key_length'), 0);
  const compress = field(meta, k('attention.compress_ratios'));
  const ratios = Arr.isArray(compress) ? Arr.getSomes(Arr.map(compress, numberOf)) : [];
  const kvLayers = field(meta, k('attention.kv_source_layers'));
  const ratio = Arr.reduce(ratios, 0, Num.max);
  const pooled = ratio > 0;
  const expertUsedCount = num(meta, k('expert_used_count'), 0);
  const indexerRows = Option.fromNullishOr(INDEXER_ROWS[arch]).pipe(
    Option.map((rows) => (pooled ? rows.pooled : rows.raw)),
    Option.getOrElse(() => 0),
  );
  return {
    path,
    kind: field(meta, 'general.type') === 'mmproj' || arch === 'clip' ? 'mmproj' : 'model',
    hasChatTemplate: Predicate.isString(field(meta, 'tokenizer.chat_template')),
    fileBytes: Num.sumAll(fileSizes),
    arch,
    name: textField(meta, 'general.name', ''),
    quant,
    params: parameterCount,
    blockCount,
    embeddingLength,
    headCount,
    headCounts,
    headCountKv,
    keyLength,
    valueLength,
    keyLengthSwa: num(meta, k('attention.key_length_swa'), keyLength),
    valueLengthSwa: num(meta, k('attention.value_length_swa'), valueLength),
    contextLength: num(meta, k('context_length'), 0),
    vocabSize: vocabOf(meta, arch, tensors),
    expertCount: num(meta, k('expert_count'), 0),
    expertUsedCount,
    fullAttentionInterval,
    slidingWindow,
    swaLayers,
    sharedKvLayers,
    nextnLayers,
    recurrent,
    recurrentLayers,
    ssmStateBytesPerSeq: Arr.filter(recurrentLayers, (flag) => flag).length * stateFloats * 4,
    indexerWidth: indexerKey * indexerRows,
    indexerPool: indexerKey * indexerRows === 0 ? 0 : Math.max(1, ratio),
    blockKeys: blockKeysOf({
      arch,
      layers: blockCount,
      ratios,
      key: keyLength * (arch === 'deepseek41' ? 1 : (headCountKv[0] ?? 1)),
      indexer: indexerKey,
      sources: Arr.isArray(kvLayers) ? Arr.getSomes(Arr.map(kvLayers, numberOf)) : [],
    }),
    feedForwardFloats: feedForwardFloats(tensors, { width: ffnWidth, used: expertUsedCount }),
    streams: Math.max(1, num(meta, k('hyper_connection.count'), 1)),
    tensors,
  };
};

/** Formats the 1-based `part` filename of a split GGUF (`<prefix>-0000k-of-<total>.gguf`). */
export const shardName = (options: {
  readonly prefix: string;
  readonly part: number;
  readonly total: string;
}): string => `${options.prefix}-${Str.padStart(5, '0')(String(options.part))}-of-${options.total}.gguf`;

/** Every part of a model: the `-0000k-of-0000N.gguf` names of a split one, in order, else the path alone. */
export const shardFiles = (path: string): ReadonlyArray<string> => {
  const shard = parseGgufShardFilename(path);
  if (shard === null) return [path];
  return times(Number(shard.total), (i) => shardName({ prefix: shard.prefix, part: i + 1, total: shard.total }));
};
