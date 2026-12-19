import { Array as Arr, Schema } from 'effect';

/** What a check looks at: the llama-server binary, llama-bench next to it, or the llama-server that is running. */
export const CompatGroup = Schema.Literals(['binary', 'bench', 'server']).annotate({
  identifier: 'CompatGroup',
  description:
    'What a compatibility check looks at: the llama-server binary, llama-bench next to it, or the running llama-server.',
});
export type CompatGroup = typeof CompatGroup.Type;

/** `skipped`: the check could not run (no llama-server running, the binary missing), so it counts for nothing. */
export const CompatStatus = Schema.Literals(['pass', 'fail', 'skipped']).annotate({
  identifier: 'CompatStatus',
  description: 'Outcome of a compatibility check; a skipped check could not run and is left out of the score.',
});
export type CompatStatus = typeof CompatStatus.Type;

/** One thing llama-webui needs of llama.cpp, and whether this build gives it. */
export const CompatCheck = Schema.Struct({
  /** Stable name of the check (`server.props`). */
  id: Schema.String,
  group: CompatGroup,
  /** What is checked, in a few words. */
  label: Schema.String,
  status: CompatStatus,
  /** What was found (a version, a count), what is missing, or why the check was skipped. */
  detail: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'CompatCheck',
  description: 'One compatibility check between llama-webui and the llama.cpp build in use, with its outcome.',
});
export type CompatCheck = typeof CompatCheck.Type;

/** What a run is asked. */
export const CompatRequest = Schema.Struct({
  /**
   * Also ask the running llama-server a reply of a few tokens. Off by default: the request takes a slot and replaces
   * the context cached there. llama-server restores it from its prompt cache (`--cache-ram`); with that cache off or
   * full, the next message of the conversation in progress reprocesses its whole history.
   */
  chat: Schema.Boolean,
}).annotate({
  identifier: 'CompatRequest',
  description:
    'Options of a compatibility run: `chat` also asks the running llama-server a reply of a few tokens, which replaces the cached context of the slot it takes (restored from the prompt cache of llama-server, unless `--cache-ram` is off or full).',
});
export type CompatRequest = typeof CompatRequest.Type;

/** The checks of one run and their score. */
export const CompatReport = Schema.Struct({
  /** Checks passed over checks run (skipped ones left out), in percent; null when none ran. */
  score: Schema.NullOr(Schema.Int),
  passed: Schema.Int,
  failed: Schema.Int,
  skipped: Schema.Int,
  /** The version of llama-webui that ran the checks. */
  version: Schema.String,
  /** The build of the llama-server binary (“b12119 (6f1e65437)”), null when `--version` cannot be read. */
  build: Schema.NullOr(Schema.String),
  checks: Schema.Array(CompatCheck),
}).annotate({
  identifier: 'CompatReport',
  description:
    'Result of a compatibility run: every check with its outcome, and the share of the checks run that passed.',
});
export type CompatReport = typeof CompatReport.Type;

const count = (checks: ReadonlyArray<CompatCheck>, status: CompatStatus): number =>
  Arr.filter(checks, (check) => check.status === status).length;

/** The report of `checks`: its counts, and its score rounded down (100 only when every check run passed). */
export const compatReport = (
  checks: ReadonlyArray<CompatCheck>,
  versions: { readonly version: string; readonly build: string | null },
): CompatReport => {
  const passed = count(checks, 'pass');
  const failed = count(checks, 'fail');
  const ran = passed + failed;
  return {
    score: ran === 0 ? null : Math.floor((passed * 100) / ran),
    passed,
    failed,
    skipped: count(checks, 'skipped'),
    version: versions.version,
    build: versions.build,
    checks,
  };
};
