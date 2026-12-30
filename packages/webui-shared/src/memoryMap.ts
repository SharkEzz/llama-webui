// Memory map page: what each buffer of the loaded model holds, tensor by tensor, and the order a token goes through it.
// DOM-free module: shared by the server and the UI.

import { Schema } from 'effect';
import { PlacementBuffer } from './topology.ts';

/** The buffers in RAM, together: `CPU`, `CPU_Mapped`, `CUDA_Host`… */
export const HOST_MEMORY = 'Host';

export const MemoryKind = Schema.Literals([
  'embedding',
  'attention',
  'ssm',
  'ffn',
  'experts',
  'norm',
  'output',
  'on-demand',
  'kv',
  'state',
]).annotate({
  identifier: 'MemoryKind',
  description:
    'What a block of memory holds: weights by role (`ssm`: recurrent and linear-attention layers; `norm`: normalizations and small helper tensors; `on-demand`: a table read from the file as needed), or a cache (`kv`, or the `state` of recurrent layers).',
});
export type MemoryKind = typeof MemoryKind.Type;

/** The label of each kind. */
export const MEMORY_KIND_LABEL: Readonly<Record<MemoryKind, string>> = {
  embedding: 'Embeddings',
  attention: 'Attention',
  ssm: 'Recurrent',
  ffn: 'Feed-forward',
  experts: 'Experts',
  norm: 'Norms and misc',
  output: 'Output',
  'on-demand': 'Read on demand',
  kv: 'KV cache',
  state: 'Recurrent state',
};

/** A layer of the model, null for what is outside of them (the embeddings, the output). */
const Layer = Schema.NullOr(Schema.Int);

/** The tensors of one kind of a layer that one device holds; a cache counts none. */
export const MemoryGroup = Schema.Struct({
  layer: Layer,
  kind: MemoryKind,
  bytes: Schema.Finite,
  tensors: Schema.Int,
}).annotate({
  identifier: 'MemoryGroup',
  description: 'Bytes of one kind (weights or cache) of one layer on one device, with its number of tensors.',
});
export type MemoryGroup = typeof MemoryGroup.Type;

export const MemoryDevice = Schema.Struct({
  /** What llama-server asked for on this device (`Host`: every buffer in RAM together). */
  buffer: PlacementBuffer,
  /** In the order of the memory: the weights as they were created, then the caches by layer. */
  groups: Schema.Array(MemoryGroup),
  /**
   * The weights' buffer minus the tensors found for it: above 0, bytes no tensor explains; below, tensors that are not
   * all there. In RAM it also counts the parts of the file mapped between two tensors.
   */
  gapBytes: Schema.Finite,
}).annotate({
  identifier: 'MemoryDevice',
  description:
    'Memory of one device: its real buffers, the groups of tensors and caches they hold, and the unexplained bytes.',
});
export type MemoryDevice = typeof MemoryDevice.Type;

/** A block a token goes through. */
export const MemoryStep = Schema.Struct({ device: Schema.String, layer: Layer, kind: MemoryKind }).annotate({
  identifier: 'MemoryStep',
  description: 'One step of a token through the model: the group it reads and the device that holds it.',
});
export type MemoryStep = typeof MemoryStep.Type;

export const MemoryMap = Schema.Struct({
  /** Name of the model, from its header. */
  model: Schema.String,
  /** Layers of the model, an MTP head included when it is loaded. */
  layers: Schema.Int,
  /**
   * `dry-run`: the tensors in use, their order and the order of the graph come from llama.cpp itself
   * (`llama-fit-params`); `computed`: worked out from the header and the arguments.
   */
  source: Schema.Literals(['dry-run', 'computed']),
  /**
   * The tensors are split between the devices (`-sm tensor`, `-sm row`): each share is an estimate, and with
   * `-sm tensor` the size of a buffer too, but for the largest one.
   */
  estimated: Schema.Boolean,
  devices: Schema.Array(MemoryDevice),
  /** In the order of the graph, one entry per group in a row and per device that holds a part of it. */
  steps: Schema.Array(MemoryStep),
}).annotate({
  identifier: 'MemoryMap',
  description:
    'What the buffers of the loaded model hold on each device, by layer and kind, and the order a token goes through them.',
});
export type MemoryMap = typeof MemoryMap.Type;

export const MemoryTensor = Schema.Struct({
  name: Schema.String,
  kind: MemoryKind,
  /** ggml type (`Q5_K`). */
  type: Schema.String,
  shape: Schema.Array(Schema.Finite),
  device: Schema.String,
  bytes: Schema.Finite,
  /** Place in the weights' buffer of the device, from the order of creation; the physical address is not known. */
  offset: Schema.Finite,
}).annotate({
  identifier: 'MemoryTensor',
  description: 'One tensor of the loaded model: type, shape, device, size and reconstructed offset in its buffer.',
});
export type MemoryTensor = typeof MemoryTensor.Type;
