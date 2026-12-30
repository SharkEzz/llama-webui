import { GGMLQuantizationType } from '@huggingface/gguf';
import { Array as Arr, Option } from 'effect';
import type { ModelInfo, TensorInfo } from '../models/gguf.ts';

/*
 * What each card holds of a tensor with `-sm tensor`: the rules of `llama_meta_device_get_split_state` (llama.cpp's
 * `src/llama-model.cpp`, read at 2bbde6cd1). Three cases, by the name of the tensor: cut between the cards in proportion
 * to their shares, cut between groups of attention heads, or copied whole on every card.
 */

/** The attention of a layer: cut between heads, unless the layer is recurrent. */
const ATTENTION =
  /^blk\.\d+\.attn_(?:(?:q|k|v|qkv)\.(?:weight|bias)|(?:qkv_gate|v_exps|output|sinks)\.weight|gate\.(?:weight|bias))$/;
const RECURRENT = /^blk\.\d+\.ssm_(?:dt\.bias|a|(?:alpha|beta|ba|beta_alpha|conv1d|out)\.weight)$/;
/** The feed-forward and the experts, not the shared ones; `down` has its width as its first dimension. */
const FEED_FORWARD = /^blk\.\d+\.ffn_(?:(up|gate|gate_up|down)(?:_exps)?\.weight|(?:up|gate)(?:_exps)?\.bias)$/;
const OUTPUT = /^output\.(?:weight|bias)$/;
/** Rows of a feed-forward a card holds at least. */
const FFN_ROWS = 128;

/** Elements of a block of `dtype`: 256 for the K-quants and those with an importance matrix, 32 for the older ones. */
const blockSize = (dtype: number): number => {
  const type = GGMLQuantizationType[dtype] ?? '';
  if (/^(?:B?F|I)\d/.test(type)) return 1;
  return /_K$|^[IT]Q/.test(type) ? 256 : 32;
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const lcm = (a: number, b: number): number => (a / gcd(a, b)) * b;

/**
 * The part of each card in `size` elements cut on multiples of `grain`: each card but the last is rounded down, so the
 * last one has what remains. `rotation` is the card the cut starts from.
 */
const cut = (options: {
  readonly size: number;
  readonly grain: number;
  readonly shares: ReadonlyArray<number>;
  readonly rotation: number;
}): ReadonlyArray<number> => {
  const { size, grain, shares, rotation } = options;
  const count = shares.length;
  const out = Arr.map(shares, () => 0);
  let share = 0;
  let low = 0;
  for (let i = 0; i < count; i++) {
    const card = (i + rotation) % count;
    share += shares[card] ?? 0;
    // The shares are quotients: a sum just under a whole number is that number.
    const end = Math.floor(size * share + 1e-6);
    const high = i === count - 1 ? size : end - (end % grain);
    out[card] = (high - low) / size;
    low = high;
  }
  return out;
};

export interface TensorSplit {
  /** The part of each card, in the order of the split. */
  readonly shares: ReadonlyArray<number>;
  /** The part of each card in a tensor: they add up to 1, or are all 1 when each card has a copy. */
  readonly tensor: (tensor: Pick<TensorInfo, 'name' | 'shape'>, layer: number | null) => ReadonlyArray<number>;
  /** The part of each card in the KV cache of a layer: that of the heads it holds. */
  readonly cache: (layer: number) => ReadonlyArray<number>;
}

/** How `model` is split between cards whose `shares` add up to 1 (`-ts`, equal without it), in the order of the split. */
export const tensorSplit = (options: {
  readonly model: ModelInfo;
  readonly shares: ReadonlyArray<number>;
}): TensorSplit => {
  const { model, shares } = options;
  const copied = Arr.map(shares, () => 1);
  const isRecurrent = (layer: number) => model.recurrentLayers[layer] === true;
  const isSwa = (layer: number) => model.swaLayers[layer] === true;
  const isShared = (layer: number) => model.sharedKvLayers[layer] === true;
  const types = new Map(Arr.map(model.tensors, (t) => [t.name, t.dtype] as const));

  const blockOf = (name: string) => blockSize(types.get(name) ?? 0);

  /** The card the cut of a layer starts from: it changes with each layer of the same type, to even them out. */
  const rotationAfter = (layer: number, counts: (other: number) => boolean): number =>
    Arr.countBy(
      model.swaLayers,
      (_, other) => counts(other) && isRecurrent(other) === isRecurrent(layer) && isSwa(other) === isSwa(layer),
    ) % shares.length;
  const rotationOf = (layer: number) => rotationAfter(layer, (other) => other < layer);
  // Gemma 4 counts its caches from the last one, so that its assistant model finds that one.
  const headRotationOf = (layer: number) =>
    model.arch === 'gemma4' ? rotationAfter(layer, (other) => other > layer && !isShared(other)) : rotationOf(layer);

  const headsOf = (layer: number): ReadonlyArray<number> => {
    const groups = model.headCount / Math.max(1, model.headCountKv[layer] ?? 1);
    const head = isSwa(layer) ? model.keyLengthSwa : model.keyLength;
    const size = model.headCount * head;
    if (isRecurrent(layer) || !(size > 0) || !Number.isInteger(groups)) return shares;
    // A card holds whole groups of the heads that share a key, of 128 elements or more when there is enough of them.
    const group = groups * head;
    let block = blockOf(`blk.${layer}.attn_output.weight`);
    while (block < 128 && block * shares.length < group) block *= 2;
    return cut({ size, grain: lcm(group, block), shares, rotation: headRotationOf(layer) });
  };
  const heads = Arr.map(model.recurrentLayers, (_, layer) => headsOf(layer));
  const cache = (layer: number) => heads[layer] ?? shares;

  /** The layer whose cache `layer` reads: the last one of its type that has one. Its heads are where that cache is. */
  const sourceOf = (layer: number): number =>
    isShared(layer)
      ? Option.getOrElse(
          Arr.findLastIndex(model.swaLayers, (swa, l) => l < layer && !isShared(l) && swa === isSwa(layer)),
          () => layer,
        )
      : layer;

  const feedForward = (layer: number, size: number): ReadonlyArray<number> => {
    const down = Arr.findFirst([`blk.${layer}.ffn_down.weight`, `blk.${layer}.ffn_down_exps.weight`], (name) =>
      types.has(name),
    );
    const block = Option.match(down, { onNone: () => 1, onSome: blockOf });
    return cut({ size, grain: lcm(block, FFN_ROWS), shares, rotation: rotationOf(layer) });
  };

  return {
    shares,
    cache,
    tensor: ({ name, shape }, layer) => {
      if (layer !== null && ATTENTION.test(name)) return cache(sourceOf(layer));
      const ffn = Option.fromNullishOr(FEED_FORWARD.exec(name));
      if (layer !== null && Option.isSome(ffn)) {
        const size = Option.fromUndefinedOr(ffn.value[1] === 'down' ? shape[0] : shape[1]);
        return Option.match(size, { onNone: () => shares, onSome: (n) => feedForward(layer, n) });
      }
      return RECURRENT.test(name) || OUTPUT.test(name) ? shares : copied;
    },
  };
};
