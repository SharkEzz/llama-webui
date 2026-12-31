import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api';
import {
  LLAMA_BUILD_LINES,
  TAG_START,
  LlamaBuild,
  LlamaBuildId,
  LlamaBuildRequest,
  LlamaBuildRun,
  LlamaBuildRunView,
  LlamaBuildStatus,
  LlamaCheckRequest,
  LlamaCommits,
  LlamaImportedOptions,
  LlamaOptions,
  LlamaRequirements,
  LlamaTag,
  LlamaTargetRequest,
  LlamaVersion,
} from '../llamaBuild.ts';
import { Settings, UPDATE_CHECK_HOURS } from '../settings.ts';
import { BenchRunning } from './BenchApi.ts';
import { LlamaBuildRunning } from './LlamaBuildErrors.ts';
import { QualityRunning } from './QualityErrors.ts';

/** git is not in the `PATH`: `git is not installed`. */
export class GitMissing extends Schema.TaggedError<GitMissing, { readonly GitMissing: unique symbol }>()(
  'GitMissing',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'GitMissing: The `git` program is not found in the `PATH`.' },
) {}

/** git ended with an error or took too long: its last words. */
export class GitFailed extends Schema.TaggedError<GitFailed, { readonly GitFailed: unique symbol }>()(
  'GitFailed',
  { message: Schema.String },
  { httpApiStatus: 502, description: 'GitFailed: A git command failed, usually because GitHub cannot be reached.' },
) {}

/** Nothing was cloned yet: `llama.cpp is not downloaded yet`. */
export class LlamaRepoMissing extends Schema.TaggedError<
  LlamaRepoMissing,
  { readonly LlamaRepoMissing: unique symbol }
>()(
  'LlamaRepoMissing',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'LlamaRepoMissing: llama.cpp has not been cloned yet.' },
) {}

/** The build of the `binary` setting is not a commit of the clone. */
export class LlamaBuildUnknown extends Schema.TaggedError<
  LlamaBuildUnknown,
  { readonly LlamaBuildUnknown: unique symbol }
>()(
  'LlamaBuildUnknown',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'LlamaBuildUnknown: The build in use cannot be read, or its commit is not in the llama.cpp clone.',
  },
) {}

/** The clone has no such tag: `No tag b1 in llama.cpp`. */
export class LlamaTagNotFound extends Schema.TaggedError<
  LlamaTagNotFound,
  { readonly LlamaTagNotFound: unique symbol }
>()(
  'LlamaTagNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'LlamaTagNotFound: The llama.cpp clone has no such tag.' },
) {}

/** A program or the disk space a build needs is missing: `CMake is not installed`. */
export class LlamaToolMissing extends Schema.TaggedError<
  LlamaToolMissing,
  { readonly LlamaToolMissing: unique symbol }
>()(
  'LlamaToolMissing',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'LlamaToolMissing: This machine lacks a program or the disk space a build of llama.cpp needs.',
  },
) {}

/** CMake refused the sources or this machine: its own message. */
export class CmakeFailed extends Schema.TaggedError<CmakeFailed, { readonly CmakeFailed: unique symbol }>()(
  'CmakeFailed',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'CmakeFailed: CMake could not configure llama.cpp.' },
) {}

/** The build in use has no `CMakeCache.txt` beside it. */
export class BuildOptionsMissing extends Schema.TaggedError<
  BuildOptionsMissing,
  { readonly BuildOptionsMissing: unique symbol }
>()(
  'BuildOptionsMissing',
  { message: Schema.String },
  {
    httpApiStatus: 404,
    description: 'BuildOptionsMissing: The options of the build in use cannot be read: it has no `CMakeCache.txt`.',
  },
) {}

/** Nothing is being compiled: `No build is running`. */
export class LlamaBuildNotRunning extends Schema.TaggedError<
  LlamaBuildNotRunning,
  { readonly LlamaBuildNotRunning: unique symbol }
>()(
  'LlamaBuildNotRunning',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'LlamaBuildNotRunning: No build of llama.cpp is in progress.' },
) {}

/** No build has this id: `Build not found`. */
export class LlamaBuildNotFound extends Schema.TaggedError<
  LlamaBuildNotFound,
  { readonly LlamaBuildNotFound: unique symbol }
>()(
  'LlamaBuildNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'LlamaBuildNotFound: No build of llama.cpp exists with the given id.' },
) {}

/** The build failed its check: it cannot be used. */
export class LlamaBuildUnusable extends Schema.TaggedError<
  LlamaBuildUnusable,
  { readonly LlamaBuildUnusable: unique symbol }
>()(
  'LlamaBuildUnusable',
  { message: Schema.String },
  { httpApiStatus: 409, description: 'LlamaBuildUnusable: The build of llama.cpp does not run, so it cannot be used.' },
) {}

/** The build is the one in use, or llama-server runs it. */
export class LlamaBuildInUse extends Schema.TaggedError<LlamaBuildInUse, { readonly LlamaBuildInUse: unique symbol }>()(
  'LlamaBuildInUse',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'LlamaBuildInUse: The build is the `binary` setting, or that of the llama-server that runs or is being launched.',
  },
) {}

const TagSearch = Schema.String.check(Schema.isPattern(TAG_START, { message: 'Expected the start of a tag' }));

const params = { id: LlamaBuildId };

/** What reading the options of a version may be refused for. */
const OptionsErrors = [
  LlamaRepoMissing,
  LlamaTagNotFound,
  LlamaBuildRunning,
  BenchRunning,
  QualityRunning,
  LlamaToolMissing,
  GitMissing,
  GitFailed,
  CmakeFailed,
] as const;

/** The clone of llama.cpp llama-webui keeps, how far the build in use is from it, and the builds made from it. */
export class LlamaBuildApi extends HttpApiGroup.make('llamaBuild')
  .add(
    HttpApiEndpoint.get('status', '/api/llama-build', { success: LlamaBuildStatus }).annotateMerge(
      OpenApi.annotations({
        summary: 'Compare the build in use with llama.cpp',
        description:
          'Reads the build of the `binary` setting and the clone of llama.cpp kept in the data folder: the commit in use, the latest known one, and how many commits separate them. Asks nothing of GitHub.',
      }),
    ),
    HttpApiEndpoint.post('clone', '/api/llama-build/clone', {
      success: LlamaBuildStatus,
      error: [GitMissing, GitFailed],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Clone llama.cpp',
        description:
          'Clones `ggml-org/llama.cpp` into the data folder, its history without the contents of its files, and answers once done. Does nothing when the clone is there. A client that leaves does not stop it.',
      }),
    ),
    HttpApiEndpoint.post('check', '/api/llama-build/check', {
      payload: LlamaCheckRequest,
      success: LlamaBuildStatus,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Check for new llama.cpp commits',
        description: `Fetches the default branch and its tags from GitHub. Without \`force\`, only when the \`checkLlamaUpdates\` setting is on and the last check is over ${UPDATE_CHECK_HOURS} hours old. A failed fetch is told in \`error\`, the rest being what the clone already knew. Does nothing without a clone.`,
      }),
    ),
    HttpApiEndpoint.get('commits', '/api/llama-build/commits', {
      query: { to: Schema.optionalKey(LlamaTag) },
      success: LlamaCommits,
      error: [LlamaRepoMissing, LlamaBuildUnknown, LlamaTagNotFound],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List the commits to another version',
        description:
          'Lists the commits between the build in use and the tag `to` (the latest commit without it), newest first. When `to` is older than the build in use, they are the commits it does not have.',
      }),
    ),
    HttpApiEndpoint.get('tags', '/api/llama-build/tags', {
      query: { q: Schema.optionalKey(TagSearch) },
      success: Schema.Array(LlamaVersion.mapFields(({ id, tag, at }) => ({ id, tag, at }))),
      error: LlamaRepoMissing,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Search the tags of llama.cpp',
        description: 'Lists the tags that start with `q` (`b137` or `137`), newest first, 50 at most.',
      }),
    ),
    HttpApiEndpoint.get('requirements', '/api/llama-build/requirements', {
      success: LlamaRequirements,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Check what a build needs',
        description:
          'Looks for the programs a llama.cpp build uses (git, CMake, a compiler, Ninja or make, ccache, nvcc) with their versions, and for the free disk space.',
      }),
    ),
    HttpApiEndpoint.post('options', '/api/llama-build/options', {
      payload: LlamaTargetRequest,
      success: LlamaOptions,
      error: OptionsErrors,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Read the options of a version',
        description:
          'Downloads the sources of the version, configures them with CMake and returns every option with its default value on this machine. Kept in memory per commit; refused during a build or a benchmark unless they are.',
      }),
    ),
    HttpApiEndpoint.post('importOptions', '/api/llama-build/options/import', {
      payload: LlamaTargetRequest,
      success: LlamaImportedOptions,
      error: [...OptionsErrors, BuildOptionsMissing],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Read the options of the build in use',
        description:
          'Returns the options the build of the `binary` setting was made with, when they differ from the defaults of the version `to`: from its `build.json` when llama-webui made it, else from the `CMakeCache.txt` of its build folder.',
      }),
    ),
    HttpApiEndpoint.get('run', '/api/llama-build/run', { success: LlamaBuildRunView }).annotateMerge(
      OpenApi.annotations({
        summary: 'Get the current or last build run',
        description: `Returns the build in progress, or the last one since llama-webui started, with the last ${LLAMA_BUILD_LINES} lines of its output. Live over \`/ws\`: \`llama-build-run\` and \`llama-build-log\`.`,
      }),
    ),
    HttpApiEndpoint.post('start', '/api/llama-build/run', {
      payload: LlamaBuildRequest,
      success: LlamaBuildRun.pipe(HttpApiSchema.status(202)),
      error: [LlamaBuildRunning, BenchRunning, QualityRunning, LlamaRepoMissing, LlamaTagNotFound, LlamaToolMissing],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Compile llama.cpp',
        description:
          'Compiles `llama-server`, `llama-bench` and `llama-fit-params` in the background, at the lowest priority (`202 Accepted`), then checks that they run and adds the build to the list. The `binary` setting is not changed. One build at a time, never during a benchmark. A CMake option can name a program that the build runs.',
      }),
    ),
    HttpApiEndpoint.post('cancel', '/api/llama-build/run/cancel', {
      success: LlamaBuildRun,
      error: LlamaBuildNotRunning,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Cancel the build',
        description: 'Stops the build in progress with every compiler it started, and answers once they are gone.',
      }),
    ),
    HttpApiEndpoint.get('builds', '/api/llama-build/builds', {
      success: Schema.Array(LlamaBuild),
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List the builds',
        description:
          'Lists the builds of llama.cpp made by llama-webui, newest first. The last three that run are kept, with the one in use.',
      }),
    ),
    HttpApiEndpoint.post('use', '/api/llama-build/builds/:id/use', {
      params,
      success: Settings,
      error: [LlamaBuildNotFound, LlamaBuildUnusable],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Use a build',
        description:
          'Sets the `binary` setting to the llama-server of the build and returns the settings. A llama-server that runs keeps its program until it is restarted.',
      }),
    ),
    HttpApiEndpoint.delete('remove', '/api/llama-build/builds/:id', {
      params,
      error: [LlamaBuildNotFound, LlamaBuildInUse, BenchRunning],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Delete a build',
        description:
          'Deletes a build with its programs (`204 No Content`). Refused for the build in use, for the one llama-server runs, and during a benchmark.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'llama.cpp build',
      description:
        'The clone of llama.cpp llama-webui keeps and the builds it makes from it, for the llama.cpp tab of the Settings page. Broadcasts `llama-build-run` and `llama-build-log` over `/ws`.',
    }),
  ) {}
