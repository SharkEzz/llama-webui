import type { MemoryKind } from '@llama-webui/shared';
import { Option, String as Str } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { EXPERTS } from '../models/sizes.ts';
import { isInputTensor } from '../tuning/memory.ts';

const LAYER = /^blk\.(\d+)\.(.*)$/;
const NORM = /norm|_scale$/;
const RECURRENT = /^ssm_|linear_attn/;
const ATTENTION = /^(?:attn_|cross_attn_|indexer\.)/;
const FEED_FORWARD = /^(?:ffn_|exp_probs)/;

/** The layer of a tensor, null outside of them. */
export const layerOf = (name: string): number | null => {
  const m = LAYER.exec(name);
  return m === null ? null : Number(m[1]);
};

/**
 * A tensor that prepares the per-layer embeddings (`per_layer_model_proj` of Gemma 3n and 4): it has no layer in its name,
 * but llama.cpp puts it with the first one. The table itself is an input, in RAM.
 */
export const isWithFirstLayer = (name: string): boolean => Str.startsWith('per_layer_')(name) && !isInputTensor(name);

/** What a tensor of `model` is for, from its name; the attention tensors of a recurrent layer are its linear attention. */
export const weightKind = (options: { readonly model: ModelInfo; readonly name: string }): MemoryKind => {
  const { model, name } = options;
  const m = Option.fromNullishOr(LAYER.exec(name));
  if (Option.isNone(m)) return isInputTensor(name) || isWithFirstLayer(name) ? 'embedding' : 'output';
  const [, layer = '', role = ''] = m.value;
  if (EXPERTS.test(role)) return 'experts';
  if (NORM.test(role)) return 'norm';
  if (RECURRENT.test(role)) return 'ssm';
  if (ATTENTION.test(role)) return model.recurrentLayers[Number(layer)] === true ? 'ssm' : 'attention';
  return FEED_FORWARD.test(role) ? 'ffn' : 'norm';
};
