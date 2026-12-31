import { Schema } from 'effect';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api';
import { DownloadItem } from '../hf.ts';
import { ModelDelete, ModelDeleted, ModelDetail, ModelList, ModelUsage } from '../models.ts';
import { ModelCommits, ModelPathRequest, ModelUpdate, ModelUpdates } from '../modelUpdates.ts';
import { UPDATE_CHECK_HOURS } from '../settings.ts';
import { AlreadyQueued, DiskFull } from './DownloadsApi.ts';
import { HubErrors } from './HfApi.ts';
import { ProfileRunning } from './ProfilesApi.ts';

/** No model of the models folder has this path: `Model not found`. */
export class ModelNotFound extends Schema.TaggedError<ModelNotFound, { readonly ModelNotFound: unique symbol }>()(
  'ModelNotFound',
  { message: Schema.String },
  {
    httpApiStatus: 404,
    description: 'ModelNotFound: No GGUF model matching this path was found in the models folder.',
  },
) {}

/** No file has the path of `GET /api/models/info`: `File not found`. */
export class ModelFileNotFound extends Schema.TaggedError<
  ModelFileNotFound,
  { readonly ModelFileNotFound: unique symbol }
>()(
  'ModelFileNotFound',
  { message: Schema.String },
  { httpApiStatus: 404, description: 'ModelFileNotFound: The requested GGUF file does not exist on disk.' },
) {}

/**
 * A model or projector path of a request that is neither under the models folder nor the model or projector of a
 * profile: `Outside the models folder and not used by a profile`.
 */
export class ModelPathRefused extends Schema.TaggedError<
  ModelPathRefused,
  { readonly ModelPathRefused: unique symbol }
>()(
  'ModelPathRefused',
  { message: Schema.String },
  {
    httpApiStatus: 403,
    description: 'ModelPathRefused: Path is outside the configured models folder and not referenced by any profile.',
  },
) {}

/** The file is not a GGUF that can be read: the read error's message (`unreadable GGUF: …`, `permission denied: …`). */
export class ModelUnreadable extends Schema.TaggedError<ModelUnreadable, { readonly ModelUnreadable: unique symbol }>()(
  'ModelUnreadable',
  { message: Schema.String },
  { httpApiStatus: 422, description: 'ModelUnreadable: The file exists on disk but cannot be parsed as a valid GGUF.' },
) {}

/**
 * A deletion of a model something uses: `The running server uses it (profile “<name>”): stop it first`,
 * `A download in progress writes it` or `A benchmark in progress uses it`.
 */
export class ModelInUse extends Schema.TaggedError<ModelInUse, { readonly ModelInUse: unique symbol }>()(
  'ModelInUse',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description:
      'ModelInUse: The model is used by the llama-server that runs or is being launched, an active download, or a running benchmark.',
  },
) {}

/** The app knows no Hugging Face repository for this model: `No Hugging Face repository is known for this model`. */
export class ModelUntracked extends Schema.TaggedError<ModelUntracked, { readonly ModelUntracked: unique symbol }>()(
  'ModelUntracked',
  { message: Schema.String },
  {
    httpApiStatus: 404,
    description:
      'ModelUntracked: The model was not downloaded by the app and its folder does not name its Hugging Face repository.',
  },
) {}

/** An update with nothing to download: `Already up to date`, or `No longer in <repo>`. */
export class ModelUpToDate extends Schema.TaggedError<ModelUpToDate, { readonly ModelUpToDate: unique symbol }>()(
  'ModelUpToDate',
  { message: Schema.String },
  {
    httpApiStatus: 409,
    description: 'ModelUpToDate: Hugging Face has no other version of this model.',
  },
) {}

/** A path of the query: `path required` when it is missing or empty. */
const RequiredPath = Schema.String.check(Schema.isMinLength(1, { message: 'path required' })).pipe(
  Schema.annotateKey({ messageMissingKey: 'path required' }),
);

const absoluteGguf = 'Absolute path to a .gguf file expected';
/** The path of a GGUF: under the models folder, or a profile's (else `ModelPathRefused`). */
const GgufPath = Schema.String.check(Schema.isPattern(/^\/.*\.[gG][gG][uU][fF]$/su, { message: absoluteGguf })).pipe(
  Schema.annotateKey({ messageMissingKey: absoluteGguf }),
);

/** The GGUFs of the models folder: the list (read again on every call), the detail of one, its usage, its deletion. */
export class ModelsApi extends HttpApiGroup.make('models')
  .add(
    HttpApiEndpoint.get('list', '/api/models', { success: ModelList }).annotateMerge(
      OpenApi.annotations({
        summary: 'Scan local GGUF models',
        description:
          'Scans the configured `modelsDir` recursively, groups multi-shard GGUF files, uses SQLite header caching (`model_cache`) and prunes missing entries.',
      }),
    ),
    HttpApiEndpoint.delete('remove', '/api/models', {
      payload: ModelDelete,
      success: ModelDeleted,
      error: [ModelNotFound, ModelInUse, ProfileRunning],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Delete a local GGUF model',
        description:
          'Deletes all shards of a model inside `modelsDir`, removes empty parent folders up to `modelsDir`, and optionally deletes referencing profiles (`deleteProfiles: true`).',
      }),
    ),
    HttpApiEndpoint.get('info', '/api/models/info', {
      query: { path: GgufPath },
      success: ModelDetail,
      error: [ModelPathRefused, ModelFileNotFound, ModelUnreadable],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Inspect one GGUF file',
        description:
          'Parses full tensor headers and weight breakdowns for an absolute `.gguf` path inside `modelsDir` or referenced by a saved profile.',
      }),
    ),
    HttpApiEndpoint.get('usage', '/api/models/usage', {
      query: { path: RequiredPath },
      success: ModelUsage,
      error: ModelNotFound,
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Check model usage before deletion',
        description:
          'Lists every shard file, every referencing profile, and any active blocker (running server, download or benchmark) for a model in `modelsDir`.',
      }),
    ),
    HttpApiEndpoint.get('updates', '/api/models/updates', { success: ModelUpdates }).annotateMerge(
      OpenApi.annotations({
        summary: 'List model updates',
        description: `Compares the local models with their Hugging Face repositories by SHA-256. A repository not read for ${UPDATE_CHECK_HOURS} hours is read again, unless the \`checkModelUpdates\` setting is off. Only repositories a model was downloaded from or verified against are read: a repository guessed from the folder of a model (\`<modelsDir>/<org>/<name>\`) is read by \`POST /api/models/updates/check\` only.`,
      }),
    ),
    HttpApiEndpoint.post('checkUpdates', '/api/models/updates/check', { success: ModelUpdates }).annotateMerge(
      OpenApi.annotations({
        summary: 'Check for model updates now',
        description:
          'Reads every repository of the local models again, whatever `checkModelUpdates` says, and returns the comparison. For a model the app did not download, the first two folders of its path (`<org>/<name>`) are sent to Hugging Face as a repository id.',
      }),
    ),
    HttpApiEndpoint.get('commits', '/api/models/commits', {
      query: { path: RequiredPath },
      success: ModelCommits,
      error: [ModelNotFound, ModelUntracked, ...HubErrors],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'List commits since a model was downloaded',
        description:
          'Lists the commits of the repository after the one the model was downloaded at (or after its date when that commit is unknown), newest first, 100 at most, marking the last one that changed its files.',
      }),
    ),
    HttpApiEndpoint.post('verify', '/api/models/verify', {
      payload: ModelPathRequest,
      success: ModelUpdate,
      error: [ModelNotFound, ModelUntracked, ...HubErrors],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Verify a model against Hugging Face',
        description:
          'Reads the files of the model whose content is unknown, computes their SHA-256 and remembers it, then compares the model with its repository. Takes as long as reading the files does.',
      }),
    ),
    HttpApiEndpoint.post('update', '/api/models/update', {
      payload: ModelPathRequest,
      success: Schema.Struct({ items: Schema.Array(DownloadItem) }).pipe(HttpApiSchema.status(202)),
      error: [ModelNotFound, ModelUntracked, ModelUpToDate, ModelInUse, ...HubErrors, AlreadyQueued, DiskFull],
    }).annotateMerge(
      OpenApi.annotations({
        summary: 'Update a model from Hugging Face',
        description:
          'Queues the files that changed (`202 Accepted`) at the last commit of the repository. They replace the version on disk together, once all are downloaded and checked; until then, and after a cancel, that version stays in place. Refused while a benchmark uses the model.',
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: 'Models',
      description:
        'Local GGUF discovery, tensor/weight inspection, reference tracking, updates from Hugging Face, and safe deletion.',
    }),
  ) {}
