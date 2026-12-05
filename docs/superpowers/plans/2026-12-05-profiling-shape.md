# Tidy the Shape of the Profiling Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Break up the four functions of `scripts/profiling/` that `repowise next` (2026-12-05, after #202) lists as critical, without changing what `pnpm profiling` does, prints, writes or exits with:

| Function                          | Finding       |
| --------------------------------- | ------------- |
| `runCommand` (`run.ts:176`)       | complexity 43 |
| `parseOptions` (`options.ts:157`) | complexity 32 |
| `figures` (`figures.ts:173`)      | complexity 30 |
| `summary` (`summary.ts:23`)       | complexity 25 |

**Architecture:**

- `figures` becomes one function per scenario, called in the same order, so the figures come out in the same order.
- `summary` becomes one function per section of the Markdown.
- `parseOptions` reads the arguments, then checks the options that go together, then picks the scenarios, each step in its own function.
- `runCommand` splits as follows:
  - its checks before anything starts go to `preflight`;
  - what it shares with its signal handlers (the pass being measured, what was written out, whether a signal came) becomes one object, `Session`, built by `newSession`;
  - its preparation (worktree, data copies, builds, profile to launch) goes to `preparePasses`;
  - the measure of one pass goes to `measurePass`.
- `runCommand` keeps the order of the steps and the exit codes.

**Tech Stack:** Node 26 scripts run as TypeScript, Vitest (`server` project covers `scripts/`), puppeteer-core with the system Chromium.

**Spec:** none: a refactor. The behaviour to keep is `scripts/profiling/` at master `e1341c6bf`. The tool's doc is `site/content/developers/contributing/profiling.mdx`.

## Global Constraints

- **Same output:**
  - the same figure ids, labels, values and kinds in the same order;
  - the same Markdown, byte for byte;
  - the same `Options` for every command line, and the same `UsageError` messages;
  - the same lines printed, files written, undo and exit codes (0, 1, 2, 3, 130).
- **No port 7860:** it is the everyday instance's (ask before using it). Real runs use `--port 7862` and a data directory under the scratchpad.
- **Scenarios with a model:** `launch` only (runs 5 and 6 of Task 0), on a copy of the user's data directory, with their llama-server stopped.
- **Equivalence checks** compare the master copy of a function with the new one, then are deleted, as for #200. They are not committed:
  - `figures` and `summary` on every pair of `results.json` under `.cache/profiling/`;
  - `parseOptions` on a generated set of command lines.
- **Rules:**
  - No sort of keys or members.
  - English comments.
  - Each commit with `pnpm lint`, `pnpm check` and `pnpm exec vitest run --project server scripts/profiling` green; the full `pnpm test` before the PR.
- **Docs:** nothing the tool does changes, so `profiling.mdx` stays as it is, and `AFFECTED` needs no entry since no folder is added.

## Review Focus

1. **The order of the figures:**
   - the report, the comparison and `--fail-on-growth` read them in order;
   - the windows of the eight scenarios that have them come after every scenario's own figures, as today.
2. **`summary`'s sentences:** the three forms of "outside the noise thresholds" and the plurals.
3. **`parseOptions`:**
   - the order of the checks, since the first failing one gives the message;
   - `report` and `--list`, which return before the checks;
   - `--affected` without a scenario.
4. **`runCommand`:**
   - A signal during the preparation or a measure undoes the pass under measure, then the rest, and exits 130.
   - A second signal exits at once.
   - A failure outside a scenario is charged to the first scenario asked.
   - The head is written out first at the end.
   - Exit code 1 for a failed scenario takes precedence over 3 for `--fail-on-growth`.
   - The signal handlers are removed before the final write.

---

### Task 0: Baseline

- [ ] On master, before any change, run and keep the output (stdout, exit code, files of the run) in the scratchpad, with the run folders kept apart from `.cache/profiling/`:
  1. `pnpm profiling startup wire --port 7862 --data-dir <scratch>/pd --name rc-plain`, which exits 0;
  2. `pnpm profiling wire --port 7862 --data-dir <scratch>/pd --base master --name rc-base --fail-on-growth`, which exits 0;
  3. `pnpm profiling wire --port 7862 --name rc-plain`, which must print the usage error "a run named rc-plain exists" and exit 2;
  4. `pnpm profiling wire --port 7862 --data-dir <scratch>/pd --name rc-int`, given a SIGINT about 20 s in, which must undo and exit 130.
  5. With the model, at the user's request and with their llama-server stopped: `node scripts/profiling/cli.ts launch --port 7862 --data-dir <copy of the data directory> --no-build --profile 6 --name rc-model`, which must stop llama-server, restore the default profile and exit 0.
  6. The same, given a SIGINT 8 s into the profile's start, which must stop llama-server, restore the default profile, free 7862 and 8080, and exit 130.
     Profile 3 is not used: llama-server aborts on it in the HIP backend (`-dev … ROCm1`, the iGPU), whatever the tool.
- [ ] Remove the run folders afterwards, or at the end of Task 4 at the latest.

### Task 1: `figures`, one function per scenario

- [ ] Before editing, copy master's `figures.ts` to `scripts/profiling/figures.old.ts`, which is not committed.
- [ ] Add a test, not committed either, that loads every `results.json` under `.cache/profiling/`. For each, `figures(new)` must deep-equal `figures(old)`.
- [ ] Move each `if (s.<scenario>)` block into `<scenario>Figures(r, push)` and call them in today's order.
- [ ] The equivalence test, `summary.test.ts` and `report/render.test.ts` pass, with `pnpm lint` and `pnpm check` green. Commit: `refactor: One function per scenario for the profiling figures`.

### Task 2: `summary`, one function per section

- [ ] Write the equivalence test first, on master's copy: for every pair (a, b) of the runs above, `summary(a, b, compare(a, b))` new equals old, as must `rows = 1`.
- [ ] Split the function:
  - the title and facts;
  - the grown table;
  - the changes;
  - the failures;
  - the notes;
  - the line of figures with no counterpart.
- [ ] The equivalence test and `summary.test.ts` pass. Commit: `refactor: The profiling summary section by section`.

### Task 3: `parseOptions`

- [ ] Write the equivalence test first, on master's copy, over the product of:
  - scenario words: none, `chat`, `load idle`, `all`, `nope`, `report x`, `report`, `report x y`;
  - each of `--list`, `--affected`, `--fail-on-growth`, `--no-build`;
  - `--base` with `master`, `-x` and the empty string;
  - `--compare before`;
  - `--name` with `..` and `pr-1`;
  - `--profile` with `3` and `x`;
  - `--port 7862`.
    The test compares the result or the `UsageError` message.
- [ ] Split `parseOptions` into:
  - `readArgs(argv)`, which returns `parseArgs`' values and positionals;
  - `optionsOf(values, now)`;
  - `checkReference(options)`, for the checks of lines 206–220 in their order;
  - `scenariosOf(positionals, affected)`.
- [ ] `options.test.ts` and the equivalence test pass. Commit: `refactor: Read the profiling command line in steps`.

### Task 4: `runCommand`

- [ ] Split the function:
  - `preflight(asked)`, lines 179–204: it returns `{ options, baseCommit, baseName, needsModel }`, or null for "nothing to measure" (exit 0).
  - `newSession(options, passes, head)`: `live`, `finish`, `undoRest`, `stopping` and the handler of a signal, with `listen()` / `unlisten()`.
  - `preparePasses(session, …)`, lines 362–388: it returns the profile id or charges the failure.
  - `measurePass(session, pass, …)`.
  - `exitCode(passes, options, head)`.
- [ ] Rerun the six commands of Task 0 on the branch, with new names. Compare with Task 0:
  - the printed lines, minus timings and the run's date;
  - the exit codes;
  - the files of each run (`run.json` keys, `results.json` scenarios, `report.html` and `summary.md` present);
  - no process left (`ss -ltn` on 7862, no Chromium of the run);
  - the worktree of the base removed.
- [ ] `pnpm lint`, `pnpm check` and the full `pnpm test` pass, and `repowise update` then `get_health` show no critical finding left on the four functions. Commit: `refactor: Split the profiling run into its steps`.

### Task 5: Review and PR

- [ ] Final review by a fresh reviewer with the Review Focus.
- [ ] Remove the equivalence tests and `*.old.ts`, then push `refactor/profiling-shape` and open `refactor: Tidy the shape of the profiling tool`. Do not merge it.
