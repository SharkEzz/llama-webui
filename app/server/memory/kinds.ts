import { layerRole, type MemoryKind } from '@llama-webui/shared';
import { Option, String as Str } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { isInputTensor } from '../tuning/memory.ts';

const LAYER = /^blk\.(\d+)\.(.*)$/;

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
  const [, layer = '', rest = ''] = m.value;
  const role = layerRole(rest);
  if (role === 'attention' && model.recurrentLayers[Number(layer)] === true) return 'ssm';
  // A name the app does not know: with the small helper tensors.
  return role ?? 'norm';
};
