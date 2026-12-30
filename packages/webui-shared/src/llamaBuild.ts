import { Schema } from 'effect';

// llama.cpp built by llama-webui: the clone it follows, and what a build needs of the machine.

/** The page of the llama.cpp repository: the clone comes from it, the links to commits and pull requests go to it. */
export const LLAMA_CPP_URL = 'https://github.com/ggml-org/llama.cpp';

/** A tag of a llama.cpp build: `b13810`. */
export const LlamaTag = Schema.String.check(Schema.isPattern(/^b\d{1,9}$/, { message: 'Expected a tag like b1234' }));

/** A commit of the clone, as a version of llama.cpp. */
export const LlamaVersion = Schema.Struct({
  /** Its full hash. */
  id: Schema.String,
  /** Its build number: how many commits lead to it, what `--version` prints. */
  number: Schema.Int,
  /** Its tag (`b13810`); null for a commit without one. */
  tag: Schema.NullOr(LlamaTag),
  title: Schema.String,
  /** When it was committed (epoch ms). */
  at: Schema.Int,
}).annotate({
  identifier: 'LlamaVersion',
  description: 'One commit of llama.cpp, with its build number and its tag.',
});
export type LlamaVersion = typeof LlamaVersion.Type;

/** What the clone is doing with GitHub. */
export const LlamaRepoWork = Schema.Literals(['clone', 'fetch']);

/** The llama.cpp in use against the clone (`GET /api/llama-build`). */
export const LlamaBuildStatus = Schema.Struct({
  /** The `binary` setting as typed. */
  binary: Schema.String,
  /** The build it reports (“b13811 (533fce6b4)”); null when `--version` cannot be read. */
  build: Schema.NullOr(Schema.String),
  /** The commit of that build in the clone; null without a clone, or for a build the clone does not know. */
  current: Schema.NullOr(LlamaVersion),
  /** The folder of the clone, there or not. */
  path: Schema.String,
  cloned: Schema.Boolean,
  /** The last commit of the default branch the clone knows; null without a clone. */
  latest: Schema.NullOr(LlamaVersion),
  /** How many commits `current` is behind `latest`; null when either is unknown. */
  behind: Schema.NullOr(Schema.Int),
  /** When GitHub last answered (epoch ms). */
  checkedAt: Schema.NullOr(Schema.Int),
  busy: Schema.NullOr(LlamaRepoWork),
  /** Why the last check failed; null when it did not. */
  error: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'LlamaBuildStatus',
  description: 'The llama.cpp build in use compared with the clone of llama.cpp llama-webui keeps.',
});
export type LlamaBuildStatus = typeof LlamaBuildStatus.Type;

export const LlamaCheckRequest = Schema.Struct({
  /** Asked for by a person: whatever the `checkLlamaUpdates` setting and the age of the last check. */
  force: Schema.Boolean,
}).annotate({
  identifier: 'LlamaCheckRequest',
  description: 'Whether to ask GitHub now, or only when the last check is old and automatic checks are on.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});

export const LlamaCommit = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** What it touches, from the prefix of its title (`cuda`, `server`…), in lower case; empty without one. */
  areas: Schema.Array(Schema.String),
  /** The pull request it was merged from. */
  pr: Schema.NullOr(Schema.Int),
  author: Schema.String,
  /** When it was committed (epoch ms). */
  at: Schema.Int,
  tag: Schema.NullOr(LlamaTag),
}).annotate({
  identifier: 'LlamaCommit',
  description: 'One commit of llama.cpp between two versions.',
});
export type LlamaCommit = typeof LlamaCommit.Type;

/** The commits between the build in use and another version (`GET /api/llama-build/commits`), newest first. */
export const LlamaCommits = Schema.Struct({
  from: LlamaVersion,
  to: LlamaVersion,
  /** `to` is older than `from`: the commits are those `to` does not have. */
  older: Schema.Boolean,
  commits: Schema.Array(LlamaCommit),
  /** How many there are: more than the ones listed when they are too many. */
  total: Schema.Int,
}).annotate({
  identifier: 'LlamaCommits',
  description: 'Commits between the llama.cpp build in use and another version, newest first (2000 at most).',
});
export type LlamaCommits = typeof LlamaCommits.Type;

/** A program a build uses. */
export const LlamaTool = Schema.Struct({
  /** `git`, `cmake`, `cc`, `cxx`, `ninja`, `make`, `ccache` or `nvcc`. */
  id: Schema.String,
  label: Schema.String,
  /** A build cannot start without it. */
  required: Schema.Boolean,
  /** `outdated`: found, but older than a build needs. */
  status: Schema.Literals(['ok', 'missing', 'outdated']),
  path: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  /** What it is for, and the version it needs. */
  purpose: Schema.String,
}).annotate({
  identifier: 'LlamaTool',
  description: 'One program a llama.cpp build uses, and whether this machine has it.',
});
export type LlamaTool = typeof LlamaTool.Type;

/** What a build needs of the machine (`GET /api/llama-build/requirements`). */
export const LlamaRequirements = Schema.Struct({
  tools: Schema.Array(LlamaTool),
  /** The free space of the disk of the data folder; null when it cannot be read. */
  freeBytes: Schema.NullOr(Schema.Finite),
  neededBytes: Schema.Finite,
  /** Every required program is there, and so is the disk space. */
  ready: Schema.Boolean,
}).annotate({
  identifier: 'LlamaRequirements',
  description: 'The programs and the disk space a llama.cpp build needs, and what this machine has.',
});
export type LlamaRequirements = typeof LlamaRequirements.Type;
