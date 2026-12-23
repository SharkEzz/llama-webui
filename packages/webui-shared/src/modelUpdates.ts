import { Schema } from 'effect';

// The updates of the downloaded models: what the server found on Hugging Face, as the Models page shows it.

/**
 * Where a model stands against its repository, told by the sha256 of its files: `current`, the same; `outdated`,
 * another version is on the Hub; `unverified`, the same size but a content the app never checked (a file it did not
 * download); `removed`, no longer in the repository; `unavailable`, the repository could not be read (`error`).
 */
export const ModelUpdateStatus = Schema.Literals([
  'current',
  'outdated',
  'unverified',
  'removed',
  'unavailable',
]).annotate({
  identifier: 'ModelUpdateStatus',
  description: 'State of a local GGUF model compared with the default branch of its Hugging Face repository.',
});
export type ModelUpdateStatus = typeof ModelUpdateStatus.Type;

export const ModelUpdate = Schema.Struct({
  /** The path of the model (`ModelEntry.path`). */
  path: Schema.String,
  /** Its repository: the one it was downloaded from, else the one its folder names (`<modelsDir>/<org>/<name>`). */
  repo: Schema.String,
  /** The page of the repository. */
  url: Schema.String,
  status: ModelUpdateStatus,
  /** The commit it was downloaded at; null when the app does not know it. */
  revision: Schema.NullOr(Schema.String),
  /** The last commit of the repository; null when it was never read. */
  latest: Schema.NullOr(Schema.String),
  /** When it was downloaded (epoch ms), else the modification time of its file. */
  since: Schema.Int,
  /** The bytes an update downloads; 0 unless `outdated`. */
  downloadBytes: Schema.Int,
  /** The running server loaded it before it was updated: a restart opens the new version. */
  restart: Schema.Boolean,
  /** Why the last read of the repository failed; null when it did not. */
  error: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'ModelUpdate',
  description: 'Comparison of one local GGUF model with its Hugging Face repository.',
});
export type ModelUpdate = typeof ModelUpdate.Type;

export const ModelUpdates = Schema.Struct({
  /** When the repositories were last read (epoch ms, the oldest of them); null when none was. */
  checkedAt: Schema.NullOr(Schema.Int),
  /** The models whose repository is known; none for a repository not read yet. */
  models: Schema.Array(ModelUpdate),
}).annotate({
  identifier: 'ModelUpdates',
  description: 'Update state of the local models whose Hugging Face repository is known.',
});
export type ModelUpdates = typeof ModelUpdates.Type;

export const ModelCommit = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The first author's account; null when the Hub gives none. */
  author: Schema.NullOr(Schema.String),
  /** ISO date. */
  date: Schema.String,
  /** The last commit that changed a file of the model. */
  touchesModel: Schema.Boolean,
}).annotate({
  identifier: 'ModelCommit',
  description: 'One commit of the Hugging Face repository of a model.',
});
export type ModelCommit = typeof ModelCommit.Type;

/** The commits of a model's repository since it was downloaded (`GET /api/models/commits`), newest first. */
export const ModelCommits = Schema.Struct({
  repo: Schema.String,
  url: Schema.String,
  commits: Schema.Array(ModelCommit),
  /** There are more than the ones listed. */
  more: Schema.Boolean,
}).annotate({
  identifier: 'ModelCommits',
  description: 'Commits of a Hugging Face repository since the local model was downloaded, newest first (100 at most).',
});
export type ModelCommits = typeof ModelCommits.Type;

/** A model of the models folder, by its path (`POST /api/models/update`, `POST /api/models/verify`). */
export const ModelPathRequest = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1, { message: 'path required' })).pipe(
    Schema.annotateKey({ messageMissingKey: 'path required' }),
  ),
}).annotate({
  identifier: 'ModelPathRequest',
  description: 'Request payload naming one local GGUF model by its path.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type ModelPathRequest = typeof ModelPathRequest.Type;
