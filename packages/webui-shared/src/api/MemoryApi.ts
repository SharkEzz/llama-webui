import { Schema, SchemaTransformation } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';
import { MemoryMap, MemoryTensor } from '../memoryMap.ts';

/** No model is loaded, its buffers are not known, or its server is external: `No model is loaded`. */
export class NoMemoryMap extends Schema.TaggedError<NoMemoryMap, { readonly NoMemoryMap: unique symbol }>()(
  'NoMemoryMap',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'NoMemoryMap: No model is loaded, llama-server did not report its buffers, or llama-webui did not start it.',
  },
) {}

/** A layer number of the query. */
const LayerNumber = Schema.String.check(Schema.isPattern(/^\d{1,6}$/)).pipe(
  Schema.decodeTo(Schema.Int, SchemaTransformation.numberFromString),
);

/** The memory map of the loaded model: its blocks, and the tensors of a layer when it is opened. */
export class MemoryApi extends HttpApiGroup.make('memory')
  .add(
    HttpApiEndpoint.get('map', '/api/memory-map', { success: Schema.NullOr(MemoryMap) }).annotateMerge(
      OpenApi.annotations({
        summary: 'Get the memory map of the loaded model',
        description:
          'Returns what each device buffer of the running `llama-server` holds, grouped by layer and kind, checked against the real buffer sizes, with the order a token goes through the groups. `null` when no model is loaded, or when llama-webui did not start its `llama-server`.',
      }),
    ),
    HttpApiEndpoint.get('tensors', '/api/memory-map/tensors', {
      query: { layer: Schema.optional(LayerNumber) },
      success: Schema.Array(MemoryTensor),
      error: NoMemoryMap,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List the tensors of one layer',
        description:
          'Returns the loaded tensors of `layer`, in memory order, or those outside the layers (embeddings, output) without it. Empty for a layer the model does not have.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Memory',
      description: 'Per-tensor memory map of the model loaded by `llama-server`.',
    }),
  ) {}
