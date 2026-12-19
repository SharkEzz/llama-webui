import { HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';
import { CompatReport, CompatRequest } from '../compat.ts';

/** The compatibility check of llama-webui against the llama.cpp build in use. */
export class CompatApi extends HttpApiGroup.make('compat')
  .add(
    HttpApiEndpoint.post('run', '/api/compat/run', { payload: CompatRequest, success: CompatReport }).annotateMerge(
      OpenApi.annotations({
        summary: 'Run the compatibility check',
        description:
          'Checks, in a few seconds, what llama-webui needs of the llama.cpp build in use: the `llama-server` binary (`--version`, `--help`, the flags llama-webui passes), `llama-bench` next to it (its devices, the flags of a benchmark), and the running `llama-server` (`/health`, `/props`, `/metrics`, `/slots`). With `chat`, it also asks it a streamed chat completion of a few tokens and reads its timings: that request takes a slot and replaces the context cached there (llama-server restores it from its prompt cache, unless `--cache-ram` is off or full), so it is off unless asked. The checks of the running server are `skipped` when none runs, when it sleeps, or while a benchmark or a quality benchmark holds it. Nothing is stored.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Compatibility',
      description: 'Compatibility of llama-webui with the llama.cpp build in use, for the Server page.',
    }),
  ) {}
