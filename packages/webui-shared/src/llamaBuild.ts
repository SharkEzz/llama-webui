import { Array as Arr, Record as Rec, Schema } from 'effect';

// llama.cpp built by llama-webui: the clone it follows, and what a build needs of the machine.

/** The page of the llama.cpp repository: the clone comes from it, the links to commits and pull requests go to it. */
export const LLAMA_CPP_URL = 'https://github.com/ggml-org/llama.cpp';

/** A tag of a llama.cpp build: `b13810`. */
export const LlamaTag = Schema.String.check(Schema.isPattern(/^b\d{1,9}$/, { message: 'Expected a tag like b1234' }));

/** The start of a tag, its `b` or not: `b137`, `137`. */
export const TAG_START = /^b?\d{0,9}$/;

/** How many builds that run are kept, besides the one in use. */
export const KEPT_BUILDS = 3;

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

/** How many commits the list between two versions holds at most. */
export const LLAMA_COMMITS_LIMIT = 2000;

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
  description: `Commits between the llama.cpp build in use and another version, newest first (${LLAMA_COMMITS_LIMIT} at most).`,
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

/** The name of a CMake variable: `GGML_CUDA`. */
export const CMAKE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Every control character: an argument holds none, and CMake reads its cache line by line. */
const CONTROL = /\p{Cc}/u;

/** CMake variables and their values, as `-DNAME=value` passes them: only the ones a person changed. */
export const CmakeValues = Schema.Record(Schema.String, Schema.String)
  .annotate({ message: 'Expected object' })
  .check(
    Schema.makeFilter((values) =>
      Arr.flatMap(Rec.toEntries(values), ([name, value]) =>
        !CMAKE_NAME.test(name)
          ? [{ path: [name], issue: `invalid CMake variable name “${name}”` }]
          : value.length > 4096 || CONTROL.test(value)
            ? [{ path: [name], issue: 'expected one line, 4096 characters at most' }]
            : [],
      ),
    ),
  );
export type CmakeValues = typeof CmakeValues.Type;

/** An option of the build of llama.cpp, read from CMake's own cache. */
export const CmakeOption = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(['BOOL', 'STRING', 'PATH', 'FILEPATH']),
  /** Its value on this machine when nothing is set. */
  value: Schema.String,
  help: Schema.String,
  /** The values CMake offers; empty when it takes any. */
  choices: Schema.Array(Schema.String),
  /** Not one of llama.cpp's own (`GGML_*`, `LLAMA_*`), or marked advanced: shown apart. */
  advanced: Schema.Boolean,
}).annotate({
  identifier: 'CmakeOption',
  description: 'One option of the build of llama.cpp, with its default value on this machine.',
});
export type CmakeOption = typeof CmakeOption.Type;

/** The version a request is about: a tag, or null for the latest commit the clone knows. */
const LlamaTarget = Schema.NullOr(LlamaTag);

export const LlamaTargetRequest = Schema.Struct({ to: LlamaTarget }).annotate({
  identifier: 'LlamaTargetRequest',
  description: 'A version of llama.cpp: a tag (`b13810`), or null for the latest commit the clone knows.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});

/** The options a version of llama.cpp has (`POST /api/llama-build/options`). */
export const LlamaOptions = Schema.Struct({
  version: LlamaVersion,
  options: Schema.Array(CmakeOption),
}).annotate({
  identifier: 'LlamaOptions',
  description: 'The CMake options of one version of llama.cpp, with their default values on this machine.',
});
export type LlamaOptions = typeof LlamaOptions.Type;

/** The options the build in use was made with (`POST /api/llama-build/options/import`). */
export const LlamaImportedOptions = Schema.Struct({
  values: CmakeValues,
  /** The file they were read from: a `CMakeCache.txt`, or the record of a build llama-webui made. */
  path: Schema.String,
}).annotate({
  identifier: 'LlamaImportedOptions',
  description: 'The options of the build in use that differ from the defaults, and the file they were read from.',
});
export type LlamaImportedOptions = typeof LlamaImportedOptions.Type;

/** How many compilers a build may run at once. */
export const MAX_BUILD_JOBS = 1024;

export const LlamaBuildRequest = Schema.Struct({
  to: LlamaTarget,
  values: CmakeValues,
  /** How many compilers run at once; null for one less than the threads of the CPU. */
  jobs: Schema.NullOr(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: MAX_BUILD_JOBS }, { message: `Between 1 and ${MAX_BUILD_JOBS} jobs` }),
    ),
  ),
}).annotate({
  identifier: 'LlamaBuildRequest',
  description: 'A build of llama.cpp: its version, the CMake options changed, and how many compilers run at once.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type LlamaBuildRequest = typeof LlamaBuildRequest.Type;

/** The steps of a build, in order. */
export const LLAMA_BUILD_STEPS = ['source', 'configure', 'compile', 'install', 'check'] as const;
export const LlamaBuildStep = Schema.Literals(LLAMA_BUILD_STEPS);
export type LlamaBuildStep = typeof LlamaBuildStep.Type;

/**
 * Why the `llama-bench` of a build could not list its devices; absent when it could. The build is usable all the same:
 * the listing can crash while a llama-server holds the cards.
 */
const DevicesError = Schema.optionalKey(Schema.String);

/** The build in progress, or the last one since llama-webui started. */
export const LlamaBuildRun = Schema.Struct({
  /** Its number since llama-webui started, from 1. */
  id: Schema.Int,
  version: LlamaVersion,
  values: CmakeValues,
  jobs: Schema.Int,
  /** `failed`: a step did, or the build does not run (`error` says why). */
  status: Schema.Literals(['running', 'done', 'failed', 'cancelled']),
  /** The step it is at, or ended at. */
  step: LlamaBuildStep,
  /** How far the compilation is: files on Ninja, percents on make; null before its first line. */
  progress: Schema.NullOr(Schema.Struct({ done: Schema.Int, total: Schema.Int })),
  startedAt: Schema.Int,
  finishedAt: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  devicesError: DevicesError,
  /** The build it left in the list, a failed check included. */
  buildId: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'LlamaBuildRun',
  description: 'The build of llama.cpp in progress, or the last one since llama-webui started.',
});
export type LlamaBuildRun = typeof LlamaBuildRun.Type;

/** A line git, CMake or a compiler wrote, numbered from 0 in its run. */
export const LlamaBuildLine = Schema.Struct({ seq: Schema.Int, text: Schema.String }).annotate({
  identifier: 'LlamaBuildLine',
  description: 'One line of the output of a build of llama.cpp.',
});
export type LlamaBuildLine = typeof LlamaBuildLine.Type;

/** How many lines of a build's output are kept. */
export const LLAMA_BUILD_LINES = 5000;

/** The current or last run and its output (`GET /api/llama-build/run`). */
export const LlamaBuildRunView = Schema.Struct({
  run: Schema.NullOr(LlamaBuildRun),
  lines: Schema.Array(LlamaBuildLine),
}).annotate({
  identifier: 'LlamaBuildRunView',
  description: `The current or last build of llama.cpp with the last lines of its output (${LLAMA_BUILD_LINES} at most).`,
});
export type LlamaBuildRunView = typeof LlamaBuildRunView.Type;

/** The folder of a build: its number, then when it was made (UTC). */
export const LlamaBuildId = Schema.String.check(Schema.isPattern(/^b\d{1,9}-\d{8}-\d{6}$/));

/** A build llama-webui made, as `build.json` keeps it beside its programs. */
export const LlamaBuildRecord = Schema.Struct({
  id: LlamaBuildId,
  version: LlamaVersion,
  values: CmakeValues,
  /** When it was made (epoch ms). */
  at: Schema.Int,
  durationMs: Schema.Int,
  sizeBytes: Schema.Finite,
  /** Why it does not run; null when its llama-server answered `--version` and `--help`. */
  error: Schema.NullOr(Schema.String),
  devicesError: DevicesError,
});
export type LlamaBuildRecord = typeof LlamaBuildRecord.Type;

/** A build of the list (`GET /api/llama-build/builds`). */
export const LlamaBuild = Schema.Struct({
  ...LlamaBuildRecord.fields,
  /** Its llama-server. */
  binary: Schema.String,
  /** The `binary` setting is its llama-server. */
  active: Schema.Boolean,
  /** The llama-server that runs is its own. */
  running: Schema.Boolean,
}).annotate({
  identifier: 'LlamaBuild',
  description: 'One build of llama.cpp made by llama-webui.',
});
export type LlamaBuild = typeof LlamaBuild.Type;
