import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';
import {
  LlamaBuildStatus,
  LlamaCheckRequest,
  LlamaCommits,
  LlamaRequirements,
  LlamaTag,
  LlamaVersion,
} from '../llamaBuild.ts';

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

/** The start of a tag, its `b` or not: `b137`, `137`. */
const TagSearch = Schema.String.check(Schema.isPattern(/^b?\d{0,9}$/, { message: 'Expected the start of a tag' }));

/** The clone of llama.cpp llama-webui keeps, and how far the build in use is from it. */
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
        description:
          'Fetches the default branch and its tags from GitHub. Without `force`, only when the `checkLlamaUpdates` setting is on and the last check is over 6 hours old. A failed fetch is told in `error`, the rest being what the clone already knew. Does nothing without a clone.',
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
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'llama.cpp build',
      description: 'The clone of llama.cpp llama-webui keeps, for the llama.cpp tab of the Settings page.',
    }),
  ) {}
