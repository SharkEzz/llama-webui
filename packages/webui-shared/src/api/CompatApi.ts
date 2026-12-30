import { HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';
import { CompatReport } from '../compat.ts';

/** The compatibility check of llama-webui against the llama.cpp build in use. */
export class CompatApi extends HttpApiGroup.make('compat')
  .add(
    HttpApiEndpoint.post('run', '/api/compat/run', { success: CompatReport }).annotateMerge(
      OpenApi.annotations({
        summary: 'Run the compatibility check',
        description:
          'Checks, in a few seconds, what llama-webui needs of the llama.cpp build in use: the `llama-server` binary (`--version`, `--help`, the flags llama-webui passes, the flags in the arguments of the profiles), `llama-bench` next to it (its devices, the flags of a benchmark), and the running `llama-server` (`/health`, `/props`, `/metrics`, `/slots`, and whether it runs the build of the binary setting). It sends nothing that takes a slot. The checks of the running server are `skipped` when none runs, when it sleeps, or while a benchmark or a quality benchmark holds it. Nothing is stored.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Compatibility',
      description: 'Compatibility of llama-webui with the llama.cpp build in use, for the Server page.',
    }),
  ) {}
