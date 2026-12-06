# Quality benchmarks (#178)

Four lots, one pull request each, in this order:

| Lot | What it delivers                                                                                 |
| --- | ------------------------------------------------------------------------------------------------ |
| L1  | The engine and the two multiple-choice benchmarks (GPQA Diamond, MMLU-Pro), API, `/ws`, dev docs |
| L2  | The Quality page, the user doc, the demo seed and screenshots                                    |
| L3  | AIME 2025                                                                                        |
| L4  | IFEval (ported checkers, flagged as approximate)                                                 |

Each lot gets its detailed plan in `docs/superpowers/plans/` before its work starts; each is green (`pnpm lint`,
`pnpm check`, `pnpm test`) before its PR.

## Why

Issue #178 asks for well-known **quality** benchmarks run from the app, so that a user can set what _their_
configuration (quantisation, flags, platform) gives next to the figures model makers publish. The app only
measures speed today (llama-bench, sweeps). Decided with the user on 2026-12-05:

- **A quick check**, not a faithful reproduction of a maker's protocol: learn within minutes to an hour whether a
  quantisation or a set of flags degrades the model.
- **First set**: GPQA Diamond, MMLU-Pro (subsets), AIME 2025, IFEval.
- **No official figure in the app**: only the user's own scores; the user compares them as they wish.
- **Approach A**: the questions go to the llama-server **already running** (managed or external), with its config.
- **Size of the user's choosing + paired test**: a few sizes per benchmark, always the head of one fixed order; an
  estimated duration; two runs compare on their common questions with a "significant or not" verdict.

## Goals, non-goals, anti-goals

- Goals: a score per run with its 95 % confidence interval; a paired comparison of two runs; each run keeps the
  configuration that produced it (profile, args, model, `/props`, sampling settings); runs can be resumed.
- Non-goals: reproducing a maker's exact protocol; benchmarks that execute code (LiveCodeBench), agent benchmarks
  (SWE-bench, DeepSWE, Terminal-Bench, τ²) or LLM-judged ones (Arena-Hard, HLE); a trial server per profile
  (approach B, possible later on top of A); showing official scores.
- Anti-goals: a score presented as "the official GPQA score"; a difference within the noise presented as a
  degradation; a truncated or unreadable answer silently counted wrong; a GPQA question published in clear text
  (the dataset's terms); a speed benchmark that stops the server in the middle of a run.

## Approaches

- **A. The running server (chosen)**: no gate, "exactly my config"; comparing two profiles means switching by hand
  between two runs.
- B. A trial server per profile through `BenchRunner`'s gate: a queue of profiles, but much more code in
  `BenchRunner` (~800 lines) and the chat cut for the whole run.
- Ruled out: an external tool (`lm-evaluation-harness`): Python, against the repo's Node-only rule.

## Datasets (checked on the Hub on 2026-12-05)

| Benchmark    | HF repo                                    | Format                                                                                       | Licence    | Access                        |
| ------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------- | ----------------------------- |
| GPQA Diamond | `Idavidrein/gpqa`, `gpqa_diamond.csv`      | CSV, 198 four-choice questions                                                               | CC-BY-4.0  | gated: token + terms accepted |
| MMLU-Pro     | `TIGER-Lab/MMLU-Pro`, split `test`         | Parquet only → JSON API `datasets-server.huggingface.co/rows` (100 rows a page, 12,102 rows) | MIT        | public                        |
| AIME 2025    | `math-ai/aime25`, `test.jsonl`             | JSONL, 30 problems, integer answers                                                          | Apache-2.0 | public (community copy)       |
| IFEval       | `google/IFEval`, `ifeval_input_data.jsonl` | JSONL, 541 prompts                                                                           | Apache-2.0 | public                        |

- GPQA, AIME, IFEval: the file is read through `resolve/<sha>` at a **revision pinned** in the code. MMLU-Pro:
  `datasets-server` **ignores** its `revision` parameter (checked: `revision=abc` answers 200), so the run records
  a **hash of the normalised content**. Everywhere a question is identified by its dataset id (`question_id` for
  MMLU-Pro) and comparisons go by those ids. Normalised to JSON in `<dataDir>/quality/<benchmark>/<hash>.json`,
  written only once every page has arrived (pages 500 ms apart, retried after 2, 5, 10, 30, 60 s, a `Retry-After`
  of a 429 or a 503 followed up to 120 s; the pages received so far kept in `rows.part` when the download stops without success and every 20 pages, so a failed download resumes
  where it stopped while the total is the same), reused afterwards. A cache file already
  present is taken as is: that is how the black-box suites and the contract suite get a real success path offline.
- **First task of L1**: read the columns of `gpqa_diamond.csv` (gated, never read during the design) with the
  user's token, and check that it has a stable id per question.
- Requests go through `HfHttp` (proxy, `LLAMA_WEBUI_TEST_OFFLINE`), the token through `hfToken`, `hfEndpoint`,
  `hubHeaders` (`app/server/hf/token.ts`), sent only to the endpoint's origin, redirects followed by hand as in
  `app/server/downloads/transfer.ts`; errors through `hubError` / `reasonOf` (`app/server/hf/HfClient.ts`). The
  download queue is **not** used (it is model-specific: `hf/paths.ts`).
- GPQA without a token, or with the terms not accepted → a dedicated error saying to accept the terms on the
  dataset's page and to set `HF_TOKEN` (or `hf auth login`), like `TokenLine` in `DownloadSheet.tsx`.
- **GPQA is never bundled nor shown off the machine**: invented test fixtures, no real question in `golden.json`,
  no site screenshot of a GPQA question (screenshots on MMLU-Pro).
- GPQA's CSV: a small in-house RFC 4180 parser (no dependency; the server imports only `node:*`).
- MMLU-Pro always comes from `datasets-server.huggingface.co` (another origin than `hfEndpoint`: an `HF_ENDPOINT`
  mirror does not apply, no token sent), ~122 pages, once, then cached. The "token required" state of GPQA in the
  catalogue means no token found (no network call); an access refused at download time gives the dedicated error.

## Order, sizes, samples

- A fixed order per benchmark: sorted by a stable hash (fixed seed) of the question id. Size N = the first N of
  that order, so a "100" run is included in a "300" run. Sizes: GPQA 50 / 100 / 198; MMLU-Pro 200 / 500 / 1,000 /
  12,102; AIME 30 (fixed); IFEval 100 / 300 / 541.
- Samples per question (k): 1 by default everywhere (AIME included: 30 × 4 with a reasoning model is far past a
  quick check), choice of 1 / 2 / 4 / 8, the duration estimate helping to choose. A question's score is the mean of
  its k samples; the run's score is the mean over questions.
- GPQA: the order of the four choices shuffled per question with a fixed seed (the same for every run).

## Prompts and grading

Prompts are fixed and versioned (`promptVersion` recorded on the run); only `content` is read, never
`reasoning_content`.

- **Multiple choice (GPQA, MMLU-Pro)**: zero-shot, told to reason then end with `Answer: X` (the shape of the
  `simple-evals` templates). Extraction as `simple-evals` does (`common.py`: `normalize_response` strips `**`,
  `$\boxed{`, `}$`, `$`, `\text{`, `\mathrm{`…, then `(?i)Answer[ \t]*:[ \t]*\$?([A-J])\$?`), last match, **only
  among the question's letters** (MMLU-Pro has 3 to 10 options; check filler options such as `N/A` in the
  downloaded rows); otherwise "unparsed". Grader tests use real shapes: `Answer: **B**`, `ANSWER: B`, `$B$`,
  `\boxed{B}`, an answer without a final line.
- **AIME**: "Please reason step by step, and put your final answer within \boxed{}." Extraction: the last
  `\boxed{…}`, then an integer 0-999 compared with the answer.
- **IFEval**: the prompt as is; the ~25 checkers ported to TS from the google-research reference (Apache-2.0). The
  reference depends on `langdetect` (31 `language:response_language` prompts and the English upper/lower-case
  instructions) and on `nltk` (words, sentences): the port is **approximate**, said so in the UI and the docs,
  without an invented error figure. L4 starts with a differential test against the reference checkers (recorded
  answers, expected Python verdicts), then decides type by type between porting and excluding (exclusion shown).
  Reported: prompt-level strict and instruction-level strict.
- Each item keeps its status: `correct`, `wrong`, `unparsed` (nothing extractable), `truncated`
  (`finish_reason: length`), `error` (the request failed). `unparsed` and `truncated` count wrong **and** are
  counted apart, shown on the run.

## Sampling and the server

- By default a request sends no sampling setting: the server's defaults apply, so the profile's. Form options:
  `max_tokens`, `temperature`, `seed`. Thinking follows the server (the profile's flags and template).
- **Every request is bounded** (`LlamaHttp` has no timeout of its own, each caller bounds its wait): `max_tokens`
  defaults to min(the benchmark's default (multiple choice 16,384, AIME 32,768, IFEval 4,096), the slot's `n_ctx`),
  so a loop ends `truncated`. As implemented (R24): the prompt is not taken off `n_ctx`; llama-server stops a reply
  at the context's limit with `finish_reason: length`, which is `truncated` all the same. A deadline per item (30 min by default, set by `layerWith` in
  tests): past it the item is `error` ("timed out"), out of the score, retried by Resume.
- Recorded on the run: the settings sent, `profileId`, the profile's args, `modelPath`, a snapshot of `/props`
  (`default_generation_settings`, `total_slots`, `n_ctx`, `build_info`), the dataset revision or hash,
  `promptVersion`.
- Target: `chatTarget` (`app/server/chat/target.ts`) + `probeUrl`; slots: `props()` (`app/server/llama/probes.ts`,
  `total_slots`). Concurrency = `total_slots` by default, can be capped.
- Requests through `streamChat` (`app/server/llama/chatStream.ts`), the answer gathered. **To add**:
  `finish_reason` in `readChatChunk` / `ChatCompletionChunk` (`packages/llamacpp-js/src/client.ts`), read at the
  choice level (as `testdata/fake/fake-llama-server.ts` sends it), with its `node:test` cases; `ChatChunk` is an
  alias and needs nothing more.

## A run's life

- Statuses: `preparing` (dataset) → `running` → `done` | `cancelled` | `interrupted` | `failed`.
- An item is one row, written when it ends: a run resumes where it stopped (Resume), only if the model and the
  server's configuration are the same, else a clear refusal. Resume takes `interrupted` and `cancelled` runs;
  "same configuration" = the same `profileId` and the same built args (managed server), or the same model,
  `n_ctx`, `build_info` and `default_generation_settings` from `/props` (external server).
- The server stopped, crashed or unreachable during a run (`LlamaStreamCut`, `LlamaUnreachable`) → the run goes
  `interrupted`, the items in flight are not counted. A model or profile change seen before an item →
  `interrupted` with the reason.
- `error` items: out of the score, counted and shown, retried by Resume. Deleting a running run: 409.
- One quality run at a time. **Exclusion with the bench**: a `ServerLock` service in the bottom group of
  `Services` (no cycle: the quality runner sits at `ChatRuns`' level, below `BenchRunner`). It holds a semaphore
  and a "bench busy" check that `BenchRunner` registers when it is built; `BenchRunner.claim` and the start of a
  quality run check the other then take their place **under that one semaphore** (atomic). The lock is **not**
  wired into `BenchRunner.busy`: its readers (`supervisor/http.ts`, `ExternalWatch.ts`, `tuning/http.ts`) would get
  the wrong `_tag` or stop watching an external server. A new error `QualityRunning` (409), added to the errors of
  the bench start, of a sweep (and its resume and validate) and of the supervisor's start, switch, restart and stop
  routes, which read `QualityRunner` themselves next to `notBenchmarking`. The chat stays allowed (it shares the
  slots).
- Order of refusals on `POST /api/quality/runs`: a quality run already going (409) → a bench going (409) → no
  server that serves (409, through `chatTarget`) → an external server in router mode (`/props` `role: router`,
  refused) → the dataset (502 `HfUnreachable`, gated access refused…). As implemented: the dataset loads after the
  202 answer, so a dataset failure makes the run `failed` with its `error.tag`, not a 502 on `POST /runs`.
- Shutdown: a `Shutdown.before` step saves the run `interrupted` (save first, then stop, `conventions.md`); at
  start, a run left `running` or `preparing` goes `interrupted` (as `SweepsRepo.stopOrphans`).

## Statistics (pure logic in `packages/webui-shared`)

- A run's interval: k = 1 → Wilson on the proportion; k > 1 → a t interval over the per-question scores.
- Comparing A and B (same benchmark, same `promptVersion`) on their common questions: the per-question difference,
  mean ± 1.96·σ/√n; "no significant difference" when the interval contains 0. Shows the common n and a warning when
  the sampling settings differ.
- Estimate before launch: the number of requests; the mean tokens per answer of an earlier run on this model (else
  the benchmark's default), the throughput of that run or else `tg` of the model's last speed benchmark → an
  estimated duration (none when no throughput is known). During the run: an ETA from the finished items.

## Code (existing patterns)

- Shared: `packages/webui-shared/src/quality.ts` (schemas, the benchmark catalogue, stats, extraction),
  `src/api/QualityApi.ts` added to `Api`; `/ws` messages `quality-run` (row + progress, throttled like
  `BenchRunner`'s `makeThrottle`) and `quality-deleted` in `src/ws.ts`.
- Server: `app/server/quality/`: `QualityRunner.ts` (service, `layerWith` with test delays and a `target`
  override like `ChatRuns`), `QualityRunsRepo.ts`, `datasets.ts` (download, normalisation, cache; replaceable in
  tests), `graders/` (mcq, aime, ifeval), `http.ts`. Migration `0019_quality` (`quality_runs`, `quality_items`).
  Registered in `Services` (`app/server/App.ts`), `ServicesTest` (`app/server/testing/services.ts`, and in
  `BenchRunner.layerWith`'s requirements), `ApiRoutes` (`app/server/http/HttpLive.ts`).
- Endpoints: `GET /api/quality/benchmarks` (catalogue, sizes, dataset state: cached / to download / token
  required), `GET /api/quality/runs`, `POST /api/quality/runs`, `GET /api/quality/runs/:id` (with items),
  `POST /api/quality/runs/:id/cancel`, `POST /api/quality/runs/:id/resume`, `DELETE /api/quality/runs/:id`,
  `GET /api/quality/compare?a=&b=`. OpenAPI annotations.
- Stored per item: the `content` answer cut at 8 KiB, the total of generated tokens (`timings.predicted_n`: the
  stream does not split content and reasoning), duration, extraction, status. Reasoning is not stored.
- Tests: `chatStub` (`app/server/testing/llama.ts`) is not enough (no `/props`, one reply at a time, no
  `finish_reason` at the choice level): it gets a `/props` route and a concurrent "reply computed from the request"
  mode.
- Web: `app/src/features/quality/`, a **Quality** page (`/quality`) in the sidebar under Benchmark: form
  (benchmark, size, k, concurrency, `max_tokens`, `temperature`, `seed`, estimate, dataset state), the live run's
  card (progress, ETA, running score, truncated and unparsed counts), history (benchmark, model, profile, size,
  score ± CI, date), a run's detail (filterable items, answer), the comparison of two runs. Calls through
  `call` / the store, as in `app/src/features/bench/`. L2 (R22): `GET /api/quality/runs/:id` returns every item with
  its reply (up to 8 KiB each: up to some 94 MiB for a whole MMLU-Pro run of one sample); the page needs a lighter items
  endpoint, paginated and without `content`, the text of one item loaded when it is opened.

## Repo obligations

- Read `app/node_modules/effect/CLAUDE.md` and `docs/superpowers/poc-effect/conventions.md` before server code.
- Contract: the suite has no llama-server, so `POST /api/quality/runs` gives the 409 "no server" there;
  hand-written cases for `GET /benchmarks`, `GET /runs`, `GET /compare` (query), the 409 `QualityRunning` refusals
  (bench, sweep, supervisor) and the 502 `HfUnreachable` of a dataset download (under `LLAMA_WEBUI_TEST_OFFLINE=1`,
  with a fake llama-server launched); `UPDATE_GOLDEN=1` then read the diff. As implemented (R25): the `QualityRunning`
  409 refusals of the bench, the sweep and the supervisor are covered by unit and HTTP tests (`ServerLock.test.ts`,
  `BenchRunner.test.ts` for the bench and the sweep, `supervisor/http.test.ts` for the server routes), not by the contract, which would need a quality run held for the length of
  those cases.
- Black-box `app/server/lifecycle.test.ts`: a quality run under SIGTERM (`interrupted`, finished items kept), with
  a pre-seeded dataset cache and the fake llama-server.
- `CLAUDE.md` (the server map: shutdown steps, dev reload, service order) updated.
- Tests: `@effect/vitest` on `ServicesTest`, the fake llama-server answering invented fixtures; graders and stats
  tested as pure functions; `llamacpp-js` `node:test` cases for `finish_reason`.
- `scripts/profiling/affected.ts`: entries for `app/server/quality/` and `app/src/features/quality/`.
- Site: L1 updates `developers/api/websocket.mdx`, `developers/server/database.mdx`, `developers/llamacpp-js.mdx`,
  a new `developers/server/quality.mdx`, `developers/architecture.mdx` (layer order) and the row in
  `developers/contributing/workflow.mdx`; L2 adds `docs/quality.mdx` (+ `nav.ts`), a `quality` case in
  `site/scripts/demo-seed.ts` and screenshots (demo instance, MMLU-Pro only). The user doc explains the limits:
  not the official protocol, noise and the paired test, IFEval approximate, GPQA gated.

## Calls made in the design (not decided by the user)

A separate Quality page in the sidebar; sampling = the server's defaults unless set; prompts and extraction in the
`simple-evals` style (multiple choice) and `\boxed{}` (AIME); the sizes above and k = 1 by default (AIME
included); `max_tokens` caps and a 30 min deadline per item; the supervisor routes refused during a run (as during
a bench); an external server in router mode refused; `error` items out of the score; reasoning not stored;
`math-ai/aime25` as the AIME source; IFEval ported to TS (approximate) rather than left out.

## Left to the builder

Exact column and type names, the precise shape of the duration estimate, UI labels, the throttle of the `/ws`
messages, the internal split of the graders.

## Verification

- `pnpm lint`, `pnpm check` (no `effect(` line), `pnpm test` (contract, `affected.test.ts`,
  `pnpm --filter llamacpp-js test` included).
- By hand (instance on 192.168.0.20:7860, profile 6, never the iGPU): MMLU-Pro 200 then GPQA 50 on a small model;
  stop llama-webui during a run → `interrupted`, Resume continues without redoing items; a speed benchmark during
  the run → 409; compare two runs (two quantisations) → a verdict; without `HF_TOKEN`, GPQA → the gated-access
  message.
