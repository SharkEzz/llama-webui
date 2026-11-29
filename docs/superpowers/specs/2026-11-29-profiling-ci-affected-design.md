# Profiling: deterministic checks in CI and `--affected` (#141, #108)

Closes what #108 planned after `--base` (#139) and the `/profiling` command (#140, PR #142).

## Decisions (2026-11-29)

- **Reference**: the pull request's base, measured in the same job (`--base origin/<base>`). No budgets in the
  repository: this lifts, for the deterministic figures only, the "No budgets, no CI" non-goal of
  `2026-11-22-profiling-tool-design.md`.
- **Effect**: the job fails when a deterministic figure **grows** past its threshold (`--fail-on-growth`, exit 3); a
  figure that shrinks never fails it. The check is not required to merge.
- **Answer**: `summary.md` in the job's summary, and one comment of the pull request (first line
  `<!-- profiling-ci -->`) edited on each push; none for a pull request from a fork (read-only token).
- **`/profiling` alone** means `--affected`; `all` and scenario names stay.
- **Slow drift**: a series of pull requests each under its threshold stays green. Every week and by hand, the same job
  measures `master` against the last `v*` tag, in its summary only, never red.

## What was built

- `scripts/profiling/affected.ts`: the `AFFECTED` table (repository path → scenarios, `'all'` or none; the longest path
  wins; a file no entry covers moves everything), `changedFiles(base)` (diff from the merge base plus untracked files).
  `affected.test.ts` fails when a folder under `app/server/`, `app/src/`, `app/src/features/` or `packages/` has no entry.
- `--affected` (base `master` by default; with names, their intersection with the diff; nothing to measure: exit 0
  without a run), `--fail-on-growth` (needs `--base` or `--compare`).
- The `wire` scenario: each page of `PAGE_PATHS` loaded cold (requests, API requests, JS files, JS and CSS bytes on the
  wire, `/ws` frames by type up to and with the first snapshot), then each replayable GET of the pages, warmed once,
  its decoded body's bytes.
- Three deterministic figure kinds (`DETERMINISTIC` in `figures.ts`), thresholds in `NOISE` (`compare.ts`):
  `requests` any difference, `assetBytes` 0.5 % and 512 B, `apiBytes` 10 % and 1 KiB. `Comparison.grown` lists the
  deterministic figures that grew; `summary.md` puts them first.
- `.github/workflows/profiling-ci.yml` and `comment.ts ci-reply`.

## Calibration

Two `wire` runs of the same build on an empty data directory: 117 figures compared, none outside its threshold. The
differences seen are the `/ws` snapshot (±100 B on ~3.2 KiB) and `/api/monitor/history` (~2 % on 8.7 KiB), both under
`apiBytes`. Requests and asset bytes were equal. A page that makes one API call more (`/settings`) gave exit 3 with
both of its request counts in the summary's first table.

## Limit

The job measures an app with no data: an empty data directory, offline, no `llama-server` (`/api/flags` answers 503 on
both sides). It catches a request more, a `/ws` frame more, a page's JS or CSS that grows; not a response that grows
only with data (models, profiles, logs, flags). Those stay for `/profiling` on real data. Seeding the job's data
directory with a fixed set is #173.
