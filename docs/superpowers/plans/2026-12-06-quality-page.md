# Quality benchmarks, L2: the Quality page — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Quality page (`/quality`), a run's page (`/quality/runs/:id`) and the comparison page
(`/quality/compare?a=&b=`), with the server changes they need, the user doc, the demo seed and the screenshots.

**Architecture:** The server keeps a reply's start and end, publishes live counts and score, reads a dataset at a
run's version without downloading, and serves a run's compact outcomes and one question on demand; `GET /runs/:id`
loses its items. The web adds a zustand store synced by `/ws` (`app/src/lib/quality.ts`), pure helpers for rows,
filters and the comparison (`app/src/features/quality/rows.ts`), and three lazy pages built from `GlassCard` and
shadcn components, like `app/src/features/bench/`.

**Tech Stack:** Effect 4 (`effect/http-api`, `@effect/vitest`), React 19, react-router, zustand, Tailwind 4, shadcn,
react-markdown (the chat's renderer), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-quality-page-design.md` (read it with its parent
`docs/superpowers/specs/2026-12-05-quality-benchmarks-design.md`, `CLAUDE.md`, `app/node_modules/effect/CLAUDE.md`
and `docs/superpowers/poc-effect/conventions.md` before server code; `conventions.mdx` › React before web code).

## Global Constraints

- Branch `feat/quality-page` (cut from `feat/quality-bench`); PR stacked on #208.
- English for code, comments, UI, messages, test names, commits. Commits end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Server: never `fetch`, `node:*` (outside the four allowed), timers or `JSON` (`Schema.fromJsonString`,
  `Effect.sleep`); numbers in a reply schema are `Schema.Int` / `Schema.Finite`, no input rules.
- Web: calls only through `call` (`app/src/lib/api.ts`), errors by `_tag` (`errorTag`), numbers and dates through
  `app/src/lib/format.ts`, no hard-coded locale, no `fetch('/api…')`, no cast on a reply.
- No real GPQA question in any committed file, fixture, golden, doc or screenshot; screenshots MMLU-Pro only.
- `CONTENT_LIMIT` = 8 KiB: a longer reply is stored as its first 2 KiB (`HEAD = 2048`), the marker line, its last
  6 KiB (`TAIL = 6144`).
- Live throttle stays 500 ms; a running run's page refetches outcomes at most every 10 s (`OUTCOMES_REFRESH_MS`).
- The two scores of different benchmarks are never on one axis; the history axis is 0–100 %.
- UI copy: the "Copy (UX writing)" section of the spec, sentence case, buttons verb + object; status shown in text,
  never by colour alone.
- Ports in tests: never 7860, 7861 or 8080. Models by hand: profile 6, never the iGPU (ROCm1).
- Each task ends green on its own tests; the last task runs `pnpm lint`, `pnpm check` (no `effect(` line),
  `pnpm test`.

## Review Focus

1. A reply whose `Answer: X` line sits past 8 KiB (a model reasoning in `content`): the stored text still shows that
   line. → Task 1, test "keeps the answer line of a long reply".
2. A run whose dataset file at its version is gone (MMLU-Pro refreshed, cache deleted): outcomes come with
   `category: null` in write order, the question view with `question: null` and its samples; no download, no 500. →
   Task 4, test "a run whose dataset version is not on the disk".
3. A run with several samples where one sample is `error`: the question's row and the comparison count only scored
   samples; a question with all samples in error is out of the comparison's common set (as `compareRuns`). → Task 5,
   tests "a question with an error sample" and "a question all in error is not common".
4. A resumed run: the live score starts from the items it keeps, not from 0. → Task 2, test "a resume's first live
   counts the kept items".
5. Two runs of different benchmarks ticked in the history: Compare stays disabled with its reason; a hand-written URL
   comparing them shows `QualityNotComparable`'s message and a link back. → Task 6 (`canCompare`, tested in Task 5)
   and Task 8.

---

### Task 1: Stored replies keep their start and end

**Files:**

- Modify: `app/server/quality/plan.ts` (replace `cutContent`), `app/server/quality/QualityRunner.ts` (its call)
- Test: `app/server/quality/plan.test.ts`
- Docs: `site/content/developers/server/quality.mdx` (§ The run's record)

**Interfaces:**

- Produces: `keepEnds: { (limits: { head: number; tail: number }): (content: string) => string; (content: string, limits: { head: number; tail: number }): string }`,
  `HEAD = 2048`, `TAIL = 6144`, `CONTENT_LIMIT = HEAD + TAIL` (8 KiB, unchanged).

- [ ] **Step 1: Write the failing tests** (`describe('keepEnds')`, replacing `describe('cutContent')`)

```ts
it('keeps a reply within the limit as it is', () => {
  expect(keepEnds('Answer: A', { head: 4, tail: 5 })).toBe('Answer: A');
});
it('keeps the start, a marker of what was cut, and the end', () => {
  expect(keepEnds('abcdefghij', { head: 2, tail: 3 })).toBe('ab\n\n[… 5 bytes cut …]\n\nhij');
});
it('never cuts inside a character', () => {
  expect(keepEnds('aéé😀b', { head: 2, tail: 3 })).toBe('a\n\n[… 8 bytes cut …]\n\nb');
});
it('keeps the answer line of a long reply', () => {
  const long = `${'x'.repeat(20_000)}\nAnswer: **C**`;
  const kept = keepEnds(long, { head: HEAD, tail: TAIL });
  expect(kept.endsWith('Answer: **C**')).toBe(true);
  expect(kept).toContain('[… 11,822 bytes cut …]');
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run app/server/quality/plan.test.ts` — FAIL (`keepEnds` not exported).
- [ ] **Step 3: Implement `keepEnds`** in `plan.ts` (dual, like `cutContent`): within `head + tail` bytes of UTF-8,
      return as is; else the longest prefix of ≤ `head` bytes, `\n\n[… <n> bytes cut …]\n\n` with `n` the bytes left out
      (`fmtInt` of `packages/webui-shared/src/format.ts`), the longest suffix of ≤ `tail` bytes, both on code-point
      boundaries. Delete `cutContent`; the runner stores `keepEnds(content, { head: HEAD, tail: TAIL })`.
- [ ] **Step 4: Run** the file — PASS; `pnpm exec vitest run app/server/quality/` — PASS.
- [ ] **Step 5: Docs** — in `quality.mdx` › The run's record, replace "cut at 8 KiB" with: the first 2 KiB, a
      `[… n bytes cut …]` line and the last 6 KiB, so the answer line is kept; runs stored before keep their start.
- [ ] **Step 6: Commit** `fix(quality): Keep the start and the end of a long reply`.

### Task 2: Live counts and score

**Files:**

- Modify: `packages/webui-shared/src/quality.ts` (`QualityLive`), `app/server/quality/QualityRunner.ts`
  (`begin`, `record`, `Progress`)
- Test: `app/server/quality/QualityRunner.test.ts`, `packages/webui-shared/src/quality.test.ts` if it decodes a live
- Docs: `site/content/developers/api/websocket.mdx` (§ quality-progress), `developers/server/quality.mdx`
  (§ WebSocket messages)

**Interfaces:**

- Produces: `QualityLive` = `{ runId, done, total, correct, unparsed, truncated, error, score, low, high, etaMs }`,
  the new fields `Schema.Int` (counts) and `Schema.NullOr(Schema.Finite)` (score, low, high), same meaning as the
  run's `counts` and `score`/`low`/`high`.

- [ ] **Step 1: Write the failing tests** in `QualityRunner.test.ts`, on the existing fake-server setup:
  - "the live counts each outcome and the running score": a run of 4 questions answering correct, wrong, unparsed,
    truncated → the last `quality-progress` before `null` has `{ done: 4, correct: 1, unparsed: 1, truncated: 1, error: 0 }`
    and `score` 0.25 with `low`/`high` equal to `wilson(1, 4)`.
  - "a resume's first live counts the kept items": a run interrupted after 2 items (1 correct), resumed → its first
    live has `done: 2, correct: 1` and `score: 0.5`.
- [ ] **Step 2: Run** `pnpm exec vitest run app/server/quality/QualityRunner.test.ts -t 'live'` — FAIL.
- [ ] **Step 3: Implement.** `Progress` keeps `scored: Map<string, QualityItemStatus>` keyed by `itemKey`, seeded in
      `begin` from `repo.scoredItems(runId)`; `record` sets the item's key (an `error` retried replaces its status) and
      counts by status; the published live computes `runInterval(Array.from(scored, …), run.samples)` only when it is
      published (not on every dropped record).
- [ ] **Step 4: Run** the runner and `packages/webui-shared` tests — PASS; `pnpm check` on the shared package and
      server shows no error (the web does not read `QualityLive` yet).
- [ ] **Step 5: Docs** — the payload's fields in `websocket.mdx` and `quality.mdx`.
- [ ] **Step 6: Commit** `feat(quality): Publish the outcome counts and the running score live`.

### Task 3: Read a dataset at a run's version

**Files:**

- Modify: `app/server/quality/QualityDatasets.ts`
- Test: `app/server/quality/QualityDatasets.test.ts`

**Interfaces:**

- Produces on `QualityDatasets`: `readonly atVersion: (benchmark: QualityBenchmark, version: string) => Effect.Effect<Option.Option<Dataset>>`
  — the file `<dataDir>/quality/<benchmark>/<fileName(version)>` decoded; `None` when it is missing or not a valid
  dataset (logged at warning); never a download. The last dataset read per benchmark is kept in memory (one per
  benchmark, keyed by version), so opening questions in turn reads the file once.

- [ ] **Step 1: Write the failing tests:** "atVersion reads the file of that version" (a written invented dataset →
      `Some` with its questions); "atVersion of a version not on the disk is None, without a request" (the `HfHttp` test
      layer records no request); "atVersion of an invalid file is None"; "a second atVersion does not read the file again"
      (delete the file after the first call → still `Some`).
- [ ] **Step 2: Run** `pnpm exec vitest run app/server/quality/QualityDatasets.test.ts -t atVersion` — FAIL.
- [ ] **Step 3: Implement** with the existing `read` and `fileName`, a `Ref<Partial<Record<QualityBenchmark, Dataset>>>`;
      `load` also stores what it reads or writes there.
- [ ] **Step 4: Run** the file — PASS.
- [ ] **Step 5: Commit** `feat(quality): Read a dataset at a given version from the cache`.

### Task 4: Outcomes and one question over the API

**Files:**

- Modify: `packages/webui-shared/src/quality.ts`, `packages/webui-shared/src/api/QualityApi.ts`,
  `packages/webui-shared/src/api/QualityErrors.ts`, `packages/webui-shared/src/api/params.ts` (if the param lives
  there), `app/server/quality/http.ts`, `app/server/quality/QualityRunsRepo.ts` (if a query without `content` is
  needed), `app/server/contract/cases.ts`, `app/server/contract/golden.json`
- Test: `app/server/quality/http.test.ts`, `packages/webui-shared/src/api/openapi.test.ts` (runs as is)
- Docs: `site/content/developers/server/quality.mdx` (§ API)

**Interfaces:**

- Consumes: `QualityDatasets.atVersion` (Task 3), `mcqPrompt` (`graders/mcq.ts`).
- Produces (shared, exported from `@llama-webui/shared`):
  - `QualityOutcome` = `QualityItem` without `content`, plus `category: Schema.NullOr(Schema.String)`.
  - `QualityQuestion` = `{ text: String, choices: Array(String), letters: String, expected: String, category: NullOr(String) }`.
  - `QualityQuestionView` = `{ question: NullOr(QualityQuestion), samples: Array(QualityItem) }`.
  - `QuestionIdParam`: a string matching `/^[A-Za-z0-9_-]{1,64}$/`, else 404 `RouteNotFound` (like `IdParam`).
  - `QualityQuestionNotFound` (404, `Question not found`).
  - Endpoints on `QualityApi`: `get` → `{ run: QualityRun }`; `outcomes` `GET /api/quality/runs/:id/outcomes` →
    `{ outcomes: Array(QualityOutcome) }` (errors `QualityRunNotFound`); `question`
    `GET /api/quality/runs/:id/questions/:questionId` → `QualityQuestionView` (errors `QualityRunNotFound`,
    `QualityQuestionNotFound`). OpenAPI summaries and descriptions as the other endpoints.
  - Order of `outcomes`: the dataset's fixed order (index of the question in `atVersion`'s questions), then `sample`;
    write order when the dataset is not there.
  - `question.choices`/`letters`/`expected`: as `mcqPrompt(q, benchmark === 'gpqa-diamond')` shows them (one helper
    `shownChoices(q, shuffle)` in `graders/mcq.ts` used by both, so the prompt and the view cannot drift).

- [ ] **Step 1: Write the failing tests** in `http.test.ts` (invented dataset written under the test data dir at the
      stored run's `datasetVersion`; adapt "a run with its items" to `{ run }` only):
  - "outcomes: no content, the subject, in the dataset's order";
  - "a run whose dataset version is not on the disk: outcomes without subject, a question view without question";
  - "the question view: the text, the choices as asked, the expected letter and every sample with its reply";
  - "a GPQA question view shows the choices in the shuffled order of its prompt" (invented `rec`-style id; the
    expected letter equals the stored item's `expected`);
  - "an unknown question is a 404 QualityQuestionNotFound, an unknown run a 404 QualityRunNotFound, a bad question id
    a 404 RouteNotFound".
- [ ] **Step 2: Run** `pnpm exec vitest run app/server/quality/http.test.ts` — FAIL.
- [ ] **Step 3: Implement** schemas, errors, endpoints and handlers; `shownChoices` in `mcq.ts` with `mcqPrompt`
      built on it.
- [ ] **Step 4: Run** `http.test.ts`, `graders/mcq.test.ts`, `openapi.test.ts` — PASS.
- [ ] **Step 5: Contract.** In the streams section where the failed run is recorded (`cases.ts` ~l. 750), also record
      `GET /api/quality/runs/:id/outcomes (failed: no items)` and `GET /api/quality/runs/:id/questions/1 (none)`; the
      matrix adds the bad and unknown ids by itself. `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts`,
      read the diff (no question text, `{ run }` without items).
- [ ] **Step 6: Docs** — the two endpoints and the lighter `GET /runs/:id` in `quality.mdx` › API.
- [ ] **Step 7: Commit** `feat(quality): Serve a run's outcomes and one question with its replies`.

### Task 5: The web store and the pure helpers

**Files:**

- Create: `app/src/lib/quality.ts`, `app/src/lib/quality.test.ts`, `app/src/features/quality/rows.ts`,
  `app/src/features/quality/rows.test.ts`, `app/src/features/quality/answerLine.ts`,
  `app/src/features/quality/answerLine.test.ts`

**Interfaces:**

- Consumes: the API of Task 4, `QualityLive` of Task 2, `questionScores`, `compareRuns`, `itemScore` (shared).
- Produces:
  - `useQuality` (zustand): `{ loaded, benchmarks, runs, live, load(), receive(m), start(req): Promise<QualityRun | null>, cancel(id), resume(id): Promise<QualityRun | null>, remove(id): Promise<boolean> }`;
    `startQualitySync()` (subscribes `quality-run`, `quality-progress`, `quality-deleted`, reloads on reconnect, as
    `startBenchSync`); errors shown by `toast` with `errorMessage`; `STATUS_LABEL: Record<QualityRunStatus, string>`;
    `resumable(run): boolean` (`interrupted`, `cancelled`, or `done` with `counts.error > 0`).
  - `rows.ts`:
    - `type Outcome = 'correct' | 'wrong' | 'unparsed' | 'truncated' | 'error'`;
    - `interface QuestionRow { questionId; category; expected; samples: ReadonlyArray<QualityOutcome>; score: number | null; correct: number; outcomes: ReadonlySet<Outcome> }`;
    - `questionRows(outcomes): ReadonlyArray<QuestionRow>` (grouped in the outcomes' order; `score` = mean of scored
      samples, null when none; `outcomes` = statuses present; `wrong` also set for `unparsed` and `truncated`, as the
      counts do);
    - `chipCounts(rows): Record<'all' | Outcome, number>` (questions);
    - `filterRows(rows, { outcome: 'all' | Outcome; category: string | null })`;
    - `type CompareFilter = 'differ' | 'a-better' | 'b-better' | 'both-wrong'`;
    - `interface CompareRow { questionId; category; expected; a: QuestionRow; b: QuestionRow }`;
    - `compareRows(a, b): ReadonlyArray<CompareRow>` (questions with a score in both, A's order);
    - `compareCounts(rows): Record<CompareFilter, number>`, `filterCompare(rows, f)`;
    - `axisPct(value: number, min: number, max: number): number` (clamped 0–100);
    - `canCompare(runs: ReadonlyArray<QualityRun>): { ok: true } | { ok: false; reason: string }` (exactly two, same
      benchmark and prompt version; reasons "Pick two runs" / "Pick two runs of the same benchmark").
  - `answerLine.ts`: `splitAtAnswer(content): { before: string; line: string; after: string } | null` — the line of
    the last `/Answer[ \t]*:/i` match, split on line boundaries.

- [ ] **Step 1: Write the failing tests:**
  - `rows.test.ts`: "groups samples by question and scores them" (`[correct, wrong]` → score 0.5, correct 1);
    "a question with an error sample" (`[correct, error]` → score 1, outcomes has `error`); "unparsed counts as wrong
    in the chips"; "filters by outcome and subject"; "compare: differ, A better, B better, both wrong" (k = 1 and a
    k = 2 case 0.5 vs 1 → b-better); "a question all in error is not common" (and the count equals
    `compareRuns(...).common` on the same items); "axisPct clamps"; "canCompare refuses one run, three runs, two
    benchmarks".
  - `answerLine.test.ts`: `'Reasoning…\n\nAnswer: **C**'` → line `Answer: **C**`; two answer lines → the last; none
    → null; `ANSWER: b` matched.
  - `quality.test.ts`: `receive` of `quality-run` inserts then replaces by id, newest first; `quality-deleted` removes;
    `quality-progress` sets and clears `live`; `resumable`.
- [ ] **Step 2: Run** `pnpm exec vitest run app/src/lib/quality.test.ts app/src/features/quality/` — FAIL.
- [ ] **Step 3: Implement** the three modules (store calls through `call((api) => api.quality.…)`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(quality): Add the web store and the helpers of the quality pages`.

### Task 6: The Quality page

**Files:**

- Create: `app/src/features/quality/QualityPage.tsx`, `QualityForm.tsx`, `QualityLiveCard.tsx`,
  `QualityHistory.tsx`, `ScoreInterval.tsx` (the interval drawn on an axis, used by the three pages), `format.ts`
  (`formatScore(score)` "74.0 %", `formatHalfWidth(low, high)` "±3.8", `modelName` reused from bench if it fits)
- Modify: `app/src/app/routes.ts` (entry `{ path: '/quality', label: 'Quality', icon: <lucide>, group: 'tune' }`
  right after `/bench`), `app/src/app/router.tsx` (`quality` lazy page), `app/src/app/routes.test.ts` if it lists
  routes, `scripts/profiling/affected.ts` (`{ path: 'app/src/features/quality/', moves: ['wire', 'pages'] }`)

**Interfaces:**

- Consumes: Task 5 (`useQuality`, `startQualitySync`, `canCompare`, `axisPct`, `resumable`), the server state
  already in the app (`useServer` of `app/src/lib/server.ts`, for the "Asks <model> · profile · slots" line and the disabled
  reason), `call((api) => api.quality.estimate({ query }))`.
- Produces: `ScoreInterval({ score, low, high, min = 0, max = 1, zero?: boolean })`.

- [ ] **Step 1: Build the page** as the spec's `/quality` section: grid
      `xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]` (as `BenchPage`), `GlassCard` for each card, the benchmark tiles as
      a radio group (keyboard-operable), size and samples as toggle groups, Advanced in a `Collapsible`, the estimate
      re-asked when benchmark, size or samples change (debounced), Start disabled with the reason in text; history table
      with a benchmark `Select`, row checkbox `aria-label="Select run #<id> for comparison"`, Compare navigating to
      `/quality/compare?a=<older>&b=<newer>`, row click to `/quality/runs/:id`, row menu (Open, Resume, Delete with
      `ConfirmDialog`); empty state copy from the spec.
- [ ] **Step 2: Check** `pnpm check` and `pnpm lint` on `app/src` — no error, no warning; `routes.test.ts` and
      `scripts/profiling/affected.test.ts` PASS; `app/server/build.test.ts` (client split per page) PASS with
      `pnpm exec vitest run app/server/build.test.ts`.
- [ ] **Step 3: Look at it** on the dev server (`pnpm dev`, http://192.168.0.20:7860/quality): empty state, the
      GPQA tile without token, a MMLU-Pro 200 run started on a small model (profile 6) with the live card counting and
      Cancel; light and dark.
- [ ] **Step 4: Commit** `feat(quality): Add the Quality page`.

### Task 7: A run's page

**Files:**

- Create: `app/src/features/quality/RunPage.tsx`, `RunHeader.tsx`, `RunConfig.tsx`, `QuestionList.tsx`,
  `QuestionView.tsx`, `ReplyView.tsx` (rendered / raw, the answer line highlighted), `useRunData.ts`
- Modify: `app/src/app/router.tsx` (`quality/runs/:id`)

**Interfaces:**

- Consumes: Task 5 (`questionRows`, `chipCounts`, `filterRows`, `splitAtAnswer`, `resumable`), Task 6
  (`ScoreInterval`, `format.ts`), `MarkdownBlocks`/the chat's `Markdown` (`app/src/features/chat/Markdown.tsx`,
  imported lazily so the chat's highlighter does not land in the Quality chunk unless a reply is shown).
- Produces: `useRunData(id): { run: QualityRun | null; outcomes: ReadonlyArray<QualityOutcome> | null; error: string | null }`
  (the run from the store when present, else `get`; outcomes refetched on a `quality-progress` of this run at most
  every `OUTCOMES_REFRESH_MS = 10_000`, and once when the run leaves `running`); `useQuestion(runId, questionId)`;
  `ReplyView({ content })` (used by Task 8).

- [ ] **Step 1: Build the page** as the spec's `/quality/runs/:id` section: back link, header card and "What produced
      it" side by side (`lg:grid-cols-[1.1fr_1fr]`), the stacked outcome bar with its legend in text, then
      `lg:grid-cols-[330px_1fr]` list / question; the list paged (50 a page), chips with counts, the subject `Select`
      (subjects of the rows, sorted), ↑ ↓ on the focused list move the selection (the page of the selection follows),
      `?q=<questionId>` kept in the URL (`replace`), the first row of the filter selected when none; the question view:
      id, subject, tokens, duration, outcome badge, text (`whitespace-pre-wrap`), choices with letter, "expected" and
      "model" labels in text and colour, one tab per sample when `samples > 1`; `ReplyView` renders
      `before` / highlighted `line` / `after` with the chat's Markdown, a "Raw" toggle shows `<pre>`; "Question not
      available. This run's dataset version is no longer on this machine." when `question` is null; Resume and Delete
      (`ConfirmDialog`, then back to `/quality`); unknown run → the `QualityRunNotFound` message and a link back.
- [ ] **Step 2: Check** `pnpm check`, `pnpm lint` — clean.
- [ ] **Step 3: Look at it** on the dev server: the run of Task 6 opened, filter Wrong, ↑ ↓, a long reply with its
      cut marker and the answer line, the raw view; a running run updating its counts and list.
- [ ] **Step 4: Commit** `feat(quality): Add a run's page with its questions`.

### Task 8: The comparison page

**Files:**

- Create: `app/src/features/quality/ComparePage.tsx`, `CompareVerdict.tsx`
- Modify: `app/src/app/router.tsx` (`quality/compare`), `RunHeader.tsx` (Compare… opens a picker of the other runs of
  the benchmark, then navigates)

**Interfaces:**

- Consumes: `call((api) => api.quality.compare({ query: { a, b } }))`, `useRunData` (both runs' outcomes, no live
  refresh needed once both are done), `compareRows`, `compareCounts`, `filterCompare`, `QuestionList`-like list,
  `useQuestion` for both runs, `ReplyView`, `ScoreInterval` with `zero`.

- [ ] **Step 1: Build the page** as the spec's `/quality/compare` section: two run summaries (A, B), the warnings
      (`samplingDiffers`: "These runs didn't use the same sampling settings."; `datasetDiffers`: "These runs used different
      versions of the dataset."), the verdict card (B − A in points, `fmt` with sign, the interval on an axis from
      −max(|low|,|high|, 0.05) to +that, zero marked, the verdict sentences of the spec, "<n> questions differ: A better on
      <x>, B better on <y>."), the filter chips with counts, the list, the open question with both replies side by side
      (`lg:grid-cols-2`); `QualityNotComparable` / `QualityRunNotFound` → message and link back; `?q=` as on a run's page.
- [ ] **Step 2: Check** `pnpm check`, `pnpm lint` — clean.
- [ ] **Step 3: Look at it** with two MMLU-Pro 200 runs (two sampling settings or two quantisations, profile 6).
- [ ] **Step 4: Commit** `feat(quality): Add the comparison of two runs`.

### Task 9: The user doc

**Files:**

- Create: `site/content/docs/quality.mdx`
- Modify: `site/content/nav.ts` (entry after Benchmark in the docs), `site/content/developers/contributing/workflow.mdx`
  (row `app/src/features/quality/**`, `app/src/lib/quality.ts` → [Quality](/docs/quality/) and
  [Quality benchmarks](/developers/server/quality/)), `site/content/docs/benchmark.mdx` (one line linking Quality for
  answer quality, if it has a "see also" spot)

- [ ] **Step 1: Write the page** (front matter `title: Quality`, `description`), sections `##`: What it measures (a
      quick check, not the makers' protocol, no official figures, your scores only); Run a benchmark (the form, sizes,
      samples, the estimate, Advanced = the server's values when empty); Read a score (the interval, unparsed, truncated,
      errors, a run's page); Compare two runs (the paired test, the noise, the verdict, the questions that differ);
      Resume (what it keeps, when it is refused); GPQA Diamond (gated: accept the terms, `HF_TOKEN` or `hf auth login`;
      its questions are never shown off your machine); Limits. `Callout`s for the noise and GPQA. Screenshots of Task 10
      (`<Screenshot name="quality" …/>`, `quality-run`, `quality-compare`).
- [ ] **Step 2: Check** `pnpm site:build`, then `pnpm --dir site check-links` — PASS; `site/src/docs/nav.test.ts`
      PASS.
- [ ] **Step 3: Commit** `docs(quality): Document the Quality page`.

### Task 10: Demo seed, screenshots, acceptance and the gate

**Files:**

- Modify: `site/scripts/demo-seed.ts` (step `quality`), `site/scripts/shots.ts` (`quality`, `quality-run`,
  `quality-compare`), `site/public/screenshots/quality*-{dark,light}[-800].webp` (generated)

- [ ] **Step 1: Seed step.** `quality`: deletes earlier demo quality runs, then for each of two demo profiles
      (asked to the user before running: two quantisations of one model, and the time the estimate gives) starts the
      profile, runs MMLU-Pro 200 × 1, waits for `done` (polling `GET /api/quality/runs/:id`), prints score and interval.
      Add it to the doc comment's step list and `STEPS`.
- [ ] **Step 2: Shots.** `quality` (`/quality`, ready on "History"), `quality-run` (`/quality/runs/<newest>?q=<a
  wrong question>`, ready on "What produced it"), `quality-compare` (`/quality/compare?a=&b=` of the two runs, ready
      on the verdict). MMLU-Pro only.
- [ ] **Step 3: Run on the demo instance** (the user frees the GPUs; command in `CLAUDE.md` › Captures d'écran):
      `pnpm --dir site demo-seed setup quality`, then `pnpm --dir site screenshots quality quality-run quality-compare`;
      look at each capture (no GPQA, no personal path).
- [ ] **Step 4: Acceptance by hand** on 192.168.0.20:7860 (profile 6): the spec's five scenarios; note each result
      in the PR's test plan.
- [ ] **Step 5: Gate.** `pnpm lint`, `pnpm check` (`pnpm check 2>&1 | grep -c 'effect('` → 0), `pnpm test` — all
      green.
- [ ] **Step 6: Commit** `docs(quality): Seed and capture the quality pages`.
