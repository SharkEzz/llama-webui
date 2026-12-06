# Quality page (#178, lot L2)

Lot L2 of `2026-12-05-quality-benchmarks-design.md` (read it first: its decisions hold here). L1 (engine, API, `/ws`,
dev docs) is in PR #208, not merged yet; L2 is built on a branch `feat/quality-page` cut from `feat/quality-bench`,
its PR stacked on #208.

L2 delivers: the **Quality** page and its two sub-pages, the server changes they need (a compact outcomes list, one
question on demand, live counts), the user doc `docs/quality.mdx`, a `quality` case in the demo seed and the
screenshots.

## Why

The user wants to set what their own configuration (quantisation, flags, platform) gives next to the figures model
makers publish, and to know whether a change of quantisation or flags degrades the model. The page is where they
launch a quick check, watch it, read why answers were wrong, and compare two runs without over-reading the noise.
The user asked for "a nice page with a clean, well-organised layout" and chose each layout below from mockups
(2026-12-06).

## Goals, non-goals, anti-goals

- Goals: launch a run with an estimate before starting; follow it live; read each run's score with its interval;
  open any question with its text, choices and the model's reply; compare two runs and see on which questions they
  differ.
- Non-goals: AIME and IFEval screens (L3, L4: the page is built so they add a benchmark, not a page); the global
  activity panel (an idea for the end of #178, not designed); official figures (never shown, spec of L1).
- Anti-goals: a difference within the noise that reads as a degradation; a GPQA question in a screenshot, the site,
  the docs or a test fixture; a page that downloads every reply of a run to show a list (R22 of L1: up to ~94 MiB).

## Decided with the user (2026-12-06)

1. **Main page, layout A ("like Benchmark")**: the form and the live run side by side on top, the history below. The
   history reads as a chart: each run's score drawn with its 95 % interval on a shared 0–100 % axis (the "scoreboard"
   reading of layout B, kept inside the history table).
2. **A run has its own page** (`/quality/runs/:id`), layout A: a header (score, interval, outcome bar, actions) and
   a "what produced it" block side by side; below, the list of questions on the left (filters by outcome and subject,
   keyboard ↑ ↓) and the open question on the right.
3. **The open question shows its text and its choices** next to the reply: expected choice in green, the model's in
   red, the reply rendered with the `Answer: X` line highlighted.
4. **Comparison has its own page** (`/quality/compare?a=&b=`), layout A: the two runs and a sampling warning; the
   difference in points on an axis around 0 with the verdict in words; below, the questions where they differ
   (filters: differ, A only right, B only right, both wrong) and the open question with both replies side by side.
5. **Data access, approach 1**: a compact list of a run's outcomes (no reply text) that the browser filters, pages
   and crosses for the comparison; one question with its replies loaded when it is opened.

## Approaches (data access)

- **1. Compact outcomes + one question on demand (chosen).** ~1 MiB of JSON for 12,032 questions × 1 sample
  (< 200 KiB gzipped, `compressJson` applies), ~8 MiB at 8 samples; every filter, page and key press is local; the
  comparison's lists are two outcome lists crossed. One `GET` per opened question.
- 2. Server-side paging and filtering (`items?status=&category=&page=`, `compare/questions?…&page=`): scales to any
     size, but a request per filter, page and step through the list, more SQL and more golden cases.
- Ruled out: keeping `GET /runs/:id` with every item and adding the question texts (the R22 problem).

## Server and API

Shared schemas in `packages/webui-shared/src/quality.ts`, endpoints in `src/api/QualityApi.ts`, OpenAPI annotations
on each (`openapi.test.ts`).

- **`GET /api/quality/runs/:id`** returns `{ run }` only (its items move to the two endpoints below). L1 is
  unreleased: nothing outside the repo reads it.
- **`GET /api/quality/runs/:id/outcomes`** → `{ outcomes }`, one entry per item (question × sample): `questionId`,
  `sample`, `status`, `extracted`, `expected`, `tokens`, `durationMs`, and the question's `category` (subject) joined
  from the run's dataset (null when the dataset at the run's `datasetVersion` is not on the disk, or the question has
  none). No `content`. In the run's fixed order. 404 `QualityRunNotFound`.
- **`GET /api/quality/runs/:id/questions/:questionId`** → the question as the model was asked it: `question` (text),
  `choices` (in the order of the prompt, so GPQA's per-question shuffle applies, `shuffledChoices`), `letters`,
  `expected` letter, `category`; and its `samples` (each item of that question, with `content`). The question part is
  `null` when the dataset at the run's `datasetVersion` is not on the disk (the page shows "Question not available"
  with the samples still readable). 404 `QualityRunNotFound`, and 404 for a question the run does not have (a new
  error or `QualityRunNotFound`'s sibling, builder's call, `_tag` distinct).
- `questionId` in the path: the dataset's id as a string (MMLU-Pro digits, GPQA `rec…` ids); its param schema
  refuses what cannot be an id (404 `RouteNotFound`, like `IdParam`).
- **Live counts and score**: `QualityLive` gains `unparsed`, `truncated`, `error`, and the running `score`, `low`,
  `high` (computed by the server as for the run, so k > 1 is right), so the live card shows them as items finish
  (today they change only on a `quality-run` status message). A running run's page refetches its `outcomes` on a
  `quality-progress` of its run, at most every 10 s, and once at its end (builder's call, 2026-12-06: no new `/ws`
  message).
- **Stored replies keep their start and their end** (decided with the user, 2026-12-06): a reply over
  `CONTENT_LIMIT` (8 KiB) is stored as its first 2 KiB, a marker line (`[… <n> bytes cut …]`, the exact count by `fmtInt`: `fmtBytes` only gives MiB and GiB) and
  its last 6 KiB, never cut inside a character, so the final `Answer: X` line is kept when it is within the last 6 KiB (today `cutContent`
  keeps the first 8 KiB and loses it). The total stays within 8 KiB plus the marker; no migration; runs already stored
  keep their old cut. Grading still reads the whole reply. `developers/server/quality.mdx` says so.
- The dataset reading goes through `QualityDatasets` (it already reads the cache); a dataset is read once per
  request, never re-downloaded by these endpoints (a missing cache file = `null` question / `category`).
- Contract: the matrix covers the new paths by itself (bad id, unknown id); hand-written successes on the seeded
  dataset cache if the suite can reach an `outcomes` / `questions` success (else the coverage test says so: a case
  with a run is not possible without a llama-server, so the coverage exception follows what L1 did for `GET /runs/:id`).
  `UPDATE_GOLDEN=1`, read the diff. No GPQA text in `golden.json`.

## Web (`app/src/features/quality/`, store `app/src/lib/quality.ts`)

Calls through `call` / `callStream` (`app/src/lib/api.ts`); state in a zustand store synced by `/ws`
(`quality-run`, `quality-progress`, `quality-deleted`) as `app/src/lib/bench.ts` does. Components from
`components/glass/GlassCard`, `components/ui/*` (shadcn), `components/Select`; formatting through `lib/format.ts`
(`fmt`, `num`, `plural`, `formatDuration`…), never a hard-coded locale. Routes in `app/src/app/routes.ts` (nav
entry **Quality** in the `tune` group, right after Benchmark; icon from lucide, builder's choice) and the router
(the two sub-pages are child routes, not nav entries). Each page lazy-loaded like the others (`build.test.ts`
checks the client is split per page).

### `/quality`

- **New run** card: the benchmark as two selectable tiles (label, a line on what it is, the dataset state:
  "Cached", "Downloads on first run", or "Token required" with the help text); size chips (the catalogue's sizes,
  the last labelled "all"); samples per question 1 / 2 / 4 / 8; an **Advanced** section collapsed by default
  (concurrency, default the server's slots; max tokens; temperature; seed; empty = the server's value); a line with
  what will be asked (model, profile, slots, from the server state already in the app); the estimate
  (`GET /api/quality/estimate`: requests and duration, or "no estimate yet" without throughput); **Start**. Disabled
  with the reason when no server serves, a run or a speed benchmark is going.
- **Live run** card (or the last run when none runs, like `BenchLiveCard`): benchmark, size × samples, model;
  running score and interval; progress bar, `done / total`, elapsed and ETA; counts (correct, wrong, unparsed,
  truncated, errors); **Cancel**.
- **History** card: a benchmark filter (one axis per benchmark: the scores of two benchmarks are not comparable);
  table rows: checkbox, benchmark, model, profile, questions × samples, the interval drawn on the shared 0–100 % axis,
  score ± half-width, unparsed · truncated, status, date, row menu (open, resume when resumable, delete with
  confirmation). Two ticked runs of the same benchmark → **Compare** (to the compare page). A click on a row opens
  its page. Empty state with an action.

### `/quality/runs/:id`

- Header card: back link; title "<benchmark> · <n> questions"; status, date, duration, tokens, samples; score in
  large type with its interval; a stacked outcome bar and its legend (correct, wrong, unparsed, truncated, errors,
  colour **and** text); actions: **Resume** (when resumable), **Compare…** (pick another run of the benchmark),
  menu (delete). A running run's page updates live.
- "What produced it" card: model, profile and its args, sampling (sent settings, else the server's defaults read
  from the `/props` snapshot), server (slots, context, build), dataset (source, version, prompt version).
- Questions: list on the left, **one row per question** (outcome chips with counts, subject select, paged, the
  selected row highlighted, ↑ ↓ moves the selection and loads the question; with samples > 1 a row shows
  "3/4 correct"), the open question on the right
  (id, subject, tokens, duration, outcome badge; text; choices with letter, expected green, model red, labelled
  in text too; the reply rendered as Markdown (the chat's renderer, lazy as in the chat) with the answer line
  highlighted, and a raw view; for samples > 1, one tab per sample). The selection is in the URL (`?q=`) so a
  question can be linked.

### `/quality/compare?a=&b=`

- Two run summaries (A, B: model, date, score ± interval); the warnings `samplingDiffers` and `datasetDiffers`.
- The verdict card: B − A in points on the common questions, the interval on an axis centred on 0 (zero marked),
  the verdict sentence (significant or not, in words, never only a colour), and the counts of questions where they
  differ.
- Questions: filters "Differ", "A better", "B better", "Both wrong" with counts, over the common questions the
  server's comparison uses (a question whose samples all failed in one run is out); per-question score = the mean of
  its scored samples; "Differ" = the two scores are not equal, "A better" / "B better" = one score above the other
  (with one sample: right in A only / B only), "Both wrong" = both at 0; the list on the left; the open question on the right
  with its choices and the two replies side by side (each with its extracted letter). Refused comparisons
  (`QualityNotComparable`, different benchmarks) show their message with a link back.

### Samples > 1 (builder's call, 2026-12-06)

The header's counts and outcome bar count **items** (question × sample), as the run's `counts`; the list's chips
count **questions**, a question matching a chip when at least one of its samples has that outcome; the open question
has one tab per sample.

## Copy (UX writing)

All strings in English, sentence case except the page title; buttons verb + object; empty states say why and what to
do; errors say what failed, why and what to do. Proposed (the builder may tune words, not meaning):

- Page title **Quality**; card titles "New run", "Running", "Last run", "History", "What produced it", "Questions".
- Empty history: "No runs yet. Pick a benchmark and start your first run."
- GPQA without token: "GPQA Diamond needs a Hugging Face token. Accept the dataset's terms on its page, then set
  HF_TOKEN or run hf auth login." (with the dataset page link, as `TokenLine` in `DownloadSheet.tsx`).
- No server: "Start a server to run a benchmark." (link to Server).
- Verdict, not significant: "No significant difference. The 95 % interval (−7.1 to +0.3 pts) includes 0."
- Verdict, significant: "B scores 5.2 pts lower. The 95 % interval (−8.0 to −2.4 pts) excludes 0."
- Estimate: "200 requests · about 14 min", or "200 requests · no estimate yet (run a benchmark once)".
- Question missing: "Question not available. This run's dataset version is no longer on this machine."

## Acceptance scenarios (checked by hand on the instance at the end)

1. "I switched from Q8_0 to Q4_K_M: did MMLU-Pro get worse?" → two runs, compare, the verdict read right (a
   difference within the noise is not read as a degradation).
2. "This run has 12 unparsed answers: is it the model or the extraction?" → the run's page, filter Unparsed, read
   the reply next to the choices.
3. "Does a 1,000-question run fit in my lunch break?" → the estimate before Start.
4. "First GPQA, no token" → the page says what to do without the docs.
5. "llama-webui restarted during a run" → Resume continues without redoing finished questions.

## Docs, demo, screenshots

- `site/content/docs/quality.mdx` (+ `site/content/nav.ts`): what it measures and what it does not (not the official
  protocol, no official figures, quick check), launching, reading a score and its interval, the paired comparison and
  noise, unparsed / truncated / errors, Resume, GPQA gated (terms + `HF_TOKEN`), IFEval approximate (when L4 lands; a
  line "coming" is not written). The `workflow.mdx` table gets the row `app/src/features/quality/` →
  `docs/quality.mdx`; `developers/server/quality.mdx` and `developers/api/websocket.mdx` updated for the new
  endpoints and live counts.
- `site/scripts/demo-seed.ts`: a `quality` case (two MMLU-Pro 200 runs on two quantisations of one demo model, on the
  demo instance's GPUs, profile 6 or equivalent, never the iGPU; the user frees the GPUs first).
- `site/scripts/shots.ts`: `quality`, `quality-run` (an MMLU-Pro wrong question open), `quality-compare`; dark and
  light; MMLU-Pro only, never GPQA.
- `scripts/profiling/affected.ts`: the `app/src/features/quality/` entry exists from L1 (check), else add it.

## Left to the builder

Component split, exact store shape, the icon, the axis drawing (SVG or CSS), list page size, Markdown renderer reuse
details, exact error tag of an unknown question, how the subject select lists subjects, the size of the estimate
request debounce.

## Verification

`pnpm lint`, `pnpm check` (no `effect(` line), `pnpm test` (contract, `openapi.test.ts`, web tests for the store and
the pure helpers: per-question scores, the differ sets, the axis placement); then the five scenarios above on
192.168.0.20:7860 (profile 6), and the site build with `check-links`.
