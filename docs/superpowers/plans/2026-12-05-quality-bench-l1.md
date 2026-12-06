# Quality benchmarks, L1: the engine and the multiple-choice benchmarks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A server that runs GPQA Diamond and MMLU-Pro against the running llama-server, stores every answer, scores
runs with a 95 % interval and compares two runs question by question, over a typed API and `/ws`.

**Architecture:** A new domain `app/server/quality/`: `QualityDatasets` (download, normalise, cache), graders (pure),
`QualityRunsRepo` (SQLite), `QualityRunner` (one run at a time, forked in its layer's scope, items in parallel up to the
server's slots), its handlers; a `ServerLock` in the bottom tier makes a quality run and a benchmark exclude each
other. Schemas and statistics live in `packages/webui-shared` (the web reuses them in L2).

**Tech Stack:** Effect 4 (`effect/http-api`, `effect/sql`, `@effect/vitest`), Node 26, SQLite (`node:sqlite`),
`llamacpp-js` (`node:test`).

**Spec:** `docs/superpowers/specs/2026-12-05-quality-benchmarks-design.md` (read it first, with `CLAUDE.md`,
`app/node_modules/effect/CLAUDE.md` and `docs/superpowers/poc-effect/conventions.md`).

## Global Constraints

- Repo rule: for how/where/why questions call a Repowise MCP tool first (`get_answer`, `search_codebase`,
  `get_context`); pass this rule on in any subagent brief.
- English for code, comments, messages, test names, commits. Commits end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; commit only when the user asks (ask once before the first).
- Never `fetch`, `node:*` (outside the four allowed), timers or `JSON` in the server: `HfHttp`, `LlamaHttp`,
  `Schema.fromJsonString`, `Effect.sleep`.
- Every number sent by a shared schema is `Schema.Int` or `Schema.Finite`; replies carry no input rules.
- `pnpm check` prints no `effect(` line; `pnpm lint` zero warnings; no rule disabled.
- Pinned dataset revisions: GPQA `Idavidrein/gpqa@83022cefff930aea54f654c0b282e74b9eeda5c6` (`gpqa_diamond.csv`).
  MMLU-Pro: `datasets-server.huggingface.co/rows?dataset=TIGER-Lab/MMLU-Pro&config=default&split=test`, 100 rows a page
  (`num_rows_total` 12,032 on 2026-12-05; `revision` is ignored there, so the version is a content hash).
- Sizes: GPQA 50 / 100 / 198; MMLU-Pro 200 / 500 / 1,000 / all. Samples: 1 / 2 / 4 / 8, default 1.
- Default `max_tokens`: 16,384, capped by the slot's `n_ctx`. Item deadline: 30 min (`layerWith({ itemTimeout })`).
- No real GPQA question in any committed file (fixtures invented).
- Ports in tests: never 7860, 7861 or 8080.

## Review Focus

1. A thinking model that spends its whole budget in `reasoning_content`, `content` empty and `finish_reason: length`:
   the item is `truncated`, never `unparsed` and never a crash (Task 6).
2. The user switches profile mid-run: the run ends `interrupted` with the reason, finished items kept, Resume
   refused with the config-mismatch message (Task 6).
3. Two `POST /api/quality/runs` at once: one run, one 409 `QualityRunning` (Task 6).
4. The MMLU-Pro download fails on a middle page: no cache file is written, the run is `failed` with the tag, the next
   start downloads again (Task 3).
5. A server whose `/props` has no `total_slots` (old build or external): concurrency 1, the run works (Task 6).

## Decisions taken while planning (the spec leaves them to the builder)

- The dataset download is part of the forked work, not of the request: `POST /api/quality/runs` answers 202 with a
  `preparing` run; a dataset failure ends it `failed` with `error: { tag, message }` (`HfGated`, `HfUnreachable`…),
  which the web reads by `tag`. The contract suite therefore records the 409 "no server", not a 502.
- The MCQ extraction lives with the graders on the server (the web never extracts).
- The content version of MMLU-Pro is `fnv1a-<hex>` of the normalised JSON (a change detector, not a checksum).
- The supervisor routes ask `ServerLock.qualityRunning`, not `QualityRunner` (same answer, no new dependency).
- `max_tokens` default = min(16,384, `n_ctx`); the prompt size is not subtracted (llama-server ends `length` itself).

---

### Task 1: `finish_reason` in `llamacpp-js`, and the GPQA columns

**Files:**

- Modify: `packages/llamacpp-js/src/client.ts:139-195`
- Test: `packages/llamacpp-js/tests/client.test.ts` (the existing file that tests `readChatChunk`; find it by name)

**Interfaces:**

- Produces: `ChatCompletionChunk['choices'][number]` gains `finish_reason?: string | null`; `readChatChunk` keeps it
  when it is a string or null, at the choice level (a choice without a `delta` but with `finish_reason` is kept).

- [x] **Step 1: GPQA's columns (checked 2026-12-05 by the controller).** `gpqa_diamond.csv` has 198 rows; read the
      columns `Question`, `Correct Answer`, `Incorrect Answer 1`, `Incorrect Answer 2`, `Incorrect Answer 3`, `Record ID`
      (unique, e.g. `recXXXXXXXXXXXXXX`: the question id) and `High-level domain` (`Biology`, `Chemistry`, `Physics`: the
      category). Other columns are ignored. Never paste a question into a file.
- [ ] **Step 2: Write the failing tests** — `readChatChunk keeps finish_reason at the choice level`:
      `readChatChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })` deep-equals
      `{ choices: [{ delta: {}, finish_reason: 'length' }] }`; `null` kept; a number dropped; a choice with no delta and
      `finish_reason: 'stop'` gives `{ finish_reason: 'stop' }`.
- [ ] **Step 3:** `pnpm --filter llamacpp-js test` → the new cases fail.
- [ ] **Step 4: Implement** in `choice()`; update the JSDoc of `ChatCompletionChunk`.
- [ ] **Step 5:** `pnpm --filter llamacpp-js test` → pass; `pnpm exec vitest run app/server/chat` still passes.
- [ ] **Step 6: Commit** `feat(llamacpp-js): Keep finish_reason of a chat chunk`.

### Task 2: Shared schemas and statistics

**Files:**

- Create: `packages/webui-shared/src/quality.ts`, `packages/webui-shared/src/qualityStats.ts`
- Modify: `packages/webui-shared/src/index.ts` (export both; check name clashes, `conventions.md` › Where a domain goes)
- Test: `packages/webui-shared/src/quality.test.ts`, `packages/webui-shared/src/qualityStats.test.ts`

**Interfaces (produced, used by every later task):**

```ts
// quality.ts
export const QualityBenchmark = Schema.Literals(['gpqa-diamond', 'mmlu-pro']); // L3/L4 add 'aime-2025', 'ifeval'
export const QualityRunStatus = Schema.Literals(['preparing', 'running', 'done', 'cancelled', 'interrupted', 'failed']);
export const QualityItemStatus = Schema.Literals(['correct', 'wrong', 'unparsed', 'truncated', 'error']);
export const QualitySamples = Schema.Literals([1, 2, 4, 8]);
export const QualitySampling: { maxTokens?: Int ≥ 1; temperature?: Finite in [0, 2]; seed?: Int }   // input rules
export const QualitySamplingStored: the same keys, Int / Finite without rules   // replies carry no input rule
export const QualityRunRequest: { benchmark; size: Int ≥ 1; samples?: QualitySamples; concurrency?: Int in [1, 64];
  sampling?: QualitySampling }  // strict, messageUnexpectedKey 'unknown key', identifier 'QualityRunRequest'
export const QualityServer: { profileId: NullOr(Int); profileName: NullOr(String); command: NullOr(String);
  modelPath: NullOr(String); props: Schema.Record(String, Unknown) }   // stored snapshot, no input rule
export const QualityCounts: { total, done, correct, wrong, unparsed, truncated, error: Int }
export const QualityRun: { id; benchmark; size; samples: Int; concurrency: Int; sampling: QualitySamplingStored;
  status; error: NullOr({ tag: String; message: String }); server: QualityServer; datasetVersion: String;
  promptVersion: Int; counts: QualityCounts; score: NullOr(Finite); low: NullOr(Finite); high: NullOr(Finite);
  tokens: Int; createdAt: Int; startedAt: NullOr(Int); finishedAt: NullOr(Int) }
export const QualityItem: { questionId: String; sample: Int; status: QualityItemStatus; extracted: NullOr(String);
  expected: String; tokens: NullOr(Int); durationMs: Int; content: String }
export const QualityLive: { runId: Int; done: Int; total: Int; correct: Int; etaMs: NullOr(Int) }
export const QualityComparison: { a: Int; b: Int; common: Int; diff: NullOr(Finite); low: NullOr(Finite);
  high: NullOr(Finite); significant: Boolean; samplingDiffers: Boolean; datasetDiffers: Boolean }
export const QUALITY_CATALOGUE: Record<QualityBenchmark, { label: string; sizes: readonly number[];
  defaultSize: number; maxTokens: number; gated: boolean; source: string }>
// gpqa-diamond: sizes [50, 100, 198], default 100, gated true; mmlu-pro: sizes [200, 500, 1000, 12032], default 200.
// qualityStats.ts
export const itemScore: (status: QualityItemStatus) => 0 | 1 | null;   // error → null
export const questionScores: (items: ReadonlyArray<QualityItem>) => ReadonlyMap<string, number>;
export const runInterval: (items: ReadonlyArray<QualityItem>, samples: number) =>
  { score: number; low: number; high: number } | null;
export const wilson: (correct: number, n: number) => { low: number; high: number };
export const compareRuns: (a: ReadonlyArray<QualityItem>, b: ReadonlyArray<QualityItem>) =>
  { common: number; diff: number | null; low: number | null; high: number | null; significant: boolean };
```

Statistics: k = 1 → Wilson (z = 1.96); k > 1 → mean of question scores ± t·s/√n; paired comparison → mean of
`b − a` over common questions ± t·s/√n, `significant` when the interval excludes 0; fewer than 2 common questions →
nulls and `false`. `t` = the 0.975 quantile for df 1…30 from a table, 1.96 beyond.

- [ ] **Step 1: Failing tests**
  - `wilson(50, 100)` ≈ `{ low: 0.4038, high: 0.5962 }` (4 decimals); `wilson(0, 10).low === 0`, `.high` ≈ 0.2775.
  - `questionScores` averages the samples of a question and skips `error` items; a question with only errors is absent.
  - `runInterval` with k = 2 and scores [1, 0.5, 0, 1, 1] gives score 0.7 and the t interval (df 4, t = 2.776).
  - `compareRuns`: 10 common questions, a all 0, b 1 on 5 → diff 0.5, interval ≈ [0.123, 0.877] (t 2.262),
    significant; identical runs → diff 0, not significant; disjoint runs → common 0, nulls.
  - Schemas: `QualityRunRequest` refuses an unknown key (`unknown key`), `size: 0`, `samples: 3`,
    `sampling.temperature: 3`; a `QualityRun` with `score: null` encodes.
- [ ] **Step 2:** `pnpm exec vitest run packages/webui-shared/src/quality` → fail.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4:** the same command passes; `pnpm check` clean.
- [ ] **Step 5: Commit** `feat(shared): Add the quality benchmark schemas and statistics`.

### Task 3: Datasets — download, normalise, cache

**Files:**

- Create: `app/server/quality/csv.ts` (RFC 4180), `app/server/quality/order.ts`, `app/server/quality/QualityDatasets.ts`
- Test: `app/server/quality/csv.test.ts`, `app/server/quality/order.test.ts`, `app/server/quality/QualityDatasets.test.ts`

**Interfaces:**

- Produces:
  ```ts
  // order.ts
  export const fnv1a: (text: string) => number;                       // 32-bit FNV-1a, unsigned
  export const ORDER_SEED = 'llama-webui-quality-v1';
  export const fixedOrder: <A>(items: ReadonlyArray<A>, id: (a: A) => string) => ReadonlyArray<A>; // by fnv1a(`${seed}:${id}`), then id
  export const shuffledChoices: (id: string, choices: ReadonlyArray<string>) => { choices: ReadonlyArray<string>; order: ReadonlyArray<number> };
  // csv.ts
  export const parseCsv: (text: string) => ReadonlyArray<ReadonlyArray<string>>;
  // QualityDatasets.ts
  export interface McqQuestion { readonly id: string; readonly question: string; readonly choices: ReadonlyArray<string>;
    readonly answer: number; readonly category: string | null }
  export interface Dataset { readonly benchmark: QualityBenchmark; readonly version: string; readonly questions: ReadonlyArray<McqQuestion> }  // in fixed order
  export class DatasetInvalid  // Schema.TaggedError { message } (a file that does not normalise)
  export class QualityDatasets extends Context.Service<QualityDatasets, {
    readonly load: (b: QualityBenchmark) => Effect.Effect<Dataset, HubError | DatasetInvalid>;
    readonly cached: (b: QualityBenchmark) => Effect.Effect<boolean>;
  }>()('@llama-webui/app/server/quality/QualityDatasets') {
    static readonly layerWith: (options: { readonly rowsEndpoint: string; readonly pageTimeout: Duration.Input;
      readonly retryDelays: ReadonlyArray<Duration.Input> }) => Layer<QualityDatasets, never, HfHttp | FileSystem | Path | AppConfig>;
    static readonly layer;   // rowsEndpoint 'https://datasets-server.huggingface.co', 30 s, ['2 seconds', '5 seconds', '10 seconds']
    static readonly layerFixed: (datasets: ReadonlyArray<Dataset>) => Layer<QualityDatasets>;  // tests
  }
  ```
- Consumes: `HfHttp`, `hfToken`, `hfEndpoint`, `hubHeaders` (`app/server/hf/token.ts`), `hubError`, `reasonOf`
  (`app/server/hf/HfClient.ts`), `HubError`/`HfGated`/`HfUnreachable` (`packages/webui-shared/src/api/HfApi.ts`), the
  data folder of `AppConfig`.

Behaviour: cache file `<dataDir>/quality/<benchmark>/<version>.json` (a `Schema.fromJsonString` of the normalised
dataset); `load` reads the newest file of the folder when one exists (accepted as is), else downloads. GPQA: one GET
of `${hfEndpoint}/datasets/Idavidrein/gpqa/resolve/<sha>/gpqa_diamond.csv`, the token sent only to the endpoint's
origin, redirects followed by hand (6 at most, as `downloads/transfer.ts`), version = the sha; choices stored
`[correct, incorrect1, incorrect2, incorrect3]`, `answer: 0` (the shuffle is applied when prompting). MMLU-Pro: pages
of 100 until `num_rows_total`, no token, each page under `pageTimeout`, a 429 or a transport failure retried on
`retryDelays`; options equal to `N/A` dropped (unless the answer), `answer` = `answer_index` re-indexed; version
`fnv1a-<hex>`; the file is written once every page arrived (write to `<name>.tmp`, then rename).

- [ ] **Step 1: Failing tests**
  - `parseCsv`: quoted fields with commas, `""` escapes, newlines inside quotes, CRLF, a trailing newline.
  - `fixedOrder`: a permutation; the same input in another order gives the same output; a prefix of the order of ids
    `q1…q300` is stable (inline snapshot of the first 5 ids, recorded on the first run).
  - `shuffledChoices`: deterministic per id, a permutation, `order[i]` is the original index of `choices[i]`.
  - `QualityDatasets` on a fake Hub (`httpStub` of `app/server/testing/llama.ts`, `HF_ENDPOINT` set through the
    test's `ConfigProvider`) and a fake rows endpoint: GPQA from an invented 3-row CSV with a token → the
    `Authorization` header sent; 403 with `x-error-code: GatedRepo` → `HfGated`; MMLU-Pro over 3 pages of 100 (rows
    invented) → 300 questions in fixed order, a cache file; a 500 on page 2 three times → `HfUnreachable`, **no cache
    file**, the next `load` requests page 1 again; a 429 then success → loaded; a pre-seeded cache file → loaded
    without any request; offline (`LLAMA_WEBUI_TEST_OFFLINE=1` → `HfHttp` offline) → `HfUnreachable`.
- [ ] **Step 2:** `pnpm exec vitest run app/server/quality` → fail.
- [ ] **Step 3: Implement** the three modules.
- [ ] **Step 4:** pass; `pnpm check` clean.
- [ ] **Step 5: Commit** `feat(quality): Download and cache the GPQA and MMLU-Pro datasets`.

### Task 4: Prompts and the multiple-choice grader

**Files:**

- Create: `app/server/quality/graders/mcq.ts`
- Test: `app/server/quality/graders/mcq.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export const PROMPT_VERSION = 1;
  export const mcqPrompt: (q: McqQuestion, shuffle: boolean) => { prompt: string; letters: string; expected: string };
  export const extractChoice: (content: string, letters: string) => string | null;
  export const gradeMcq: (reply: { content: string; finishReason: string | null }, letters: string, expected: string)
    => { status: 'correct' | 'wrong' | 'unparsed' | 'truncated'; extracted: string | null };
  ```

  `shuffle` is true for GPQA (through `shuffledChoices`), false for MMLU-Pro. Template (simple-evals'
  `QUERY_TEMPLATE_MULTICHOICE`, letters joined): `Answer the following multiple choice question. The last line of your
  response should be of the following format: 'Answer: $LETTER' (without quotes) where LETTER is one of <letters>.
  Think step by step before answering.\n\n<question>\n\n<A) …\nB) …>`.
  Extraction: `normalize_response` of simple-evals (remove `**`, `$\boxed{`, `}$`, `\$`, `$\text{`, `$`, `\mathrm{`,
  `\{`, `\text`, `\(`, `\mathbf{`, `{`, `\boxed`), then the last match of `/Answer[ \t]*:[ \t]*\$?([A-J])\$?/gi`,
  upper-cased, kept only when in `letters`. Grade: `finishReason === 'length'` → `truncated` whatever was extracted
  before; no extraction → `unparsed`.

- [ ] **Step 1: Failing tests** — `Answer: B`, `ANSWER: b`, `Answer: **B**`, `Answer: $B$`, `Answer: \boxed{B}`,
      `Answer: (B)` → `null` (simple-evals does not read it; the test pins that behaviour), two answers →
      the last, `Answer: E` with letters `ABCD` → `null`, empty content → `unparsed`, `finishReason: 'length'` with
      `Answer: B` → `truncated`; `mcqPrompt` of a 10-option question lists `A)`…`J)` and says `ABCDEFGHIJ`; GPQA's
      `expected` follows the shuffle.
- [ ] **Step 2–4:** fail, implement, pass (`pnpm exec vitest run app/server/quality/graders`).
- [ ] **Step 5: Commit** `feat(quality): Grade multiple-choice answers`.

### Task 5: Tables, repository and the server lock

**Files:**

- Modify: `app/server/db/migrations.ts` (add `'0019_quality'`)
- Create: `app/server/quality/QualityRunsRepo.ts`, `app/server/runtime/ServerLock.ts`
- Modify: `packages/webui-shared/src/api/QualityApi.ts` (create it now with the errors only: `QualityRunning` 409,
  `QualityRunNotFound` 404, `QualityRunStillRunning` 409, `QualityNothingToResume` 409, `QualityConfigChanged` 409,
  `QualityServerUnsupported` 409, `QualityRunNotRunning` 409, `QualityNotComparable` 409), `app/server/bench/BenchRunner.ts` (claim), `packages/webui-shared/src/api/BenchApi.ts`
  (`QualityRunning` in `BenchStartErrors`), `app/server/supervisor/http.ts` (`notBenchmarking`),
  `packages/webui-shared/src/api/ServerApi.ts` (errors of start/switch/restart/stop), `app/server/App.ts`,
  `app/server/testing/services.ts`
- Test: `app/server/quality/QualityRunsRepo.test.ts`, `app/server/runtime/ServerLock.test.ts`,
  `app/server/bench/BenchRunner.test.ts` (one case), `app/server/supervisor/http.test.ts` (one case)

**Interfaces:**

- Produces:
  ```sql
  CREATE TABLE quality_runs(id INTEGER PRIMARY KEY AUTOINCREMENT, benchmark TEXT NOT NULL, size INTEGER NOT NULL,
    samples INTEGER NOT NULL, concurrency INTEGER NOT NULL, sampling_json TEXT NOT NULL, status TEXT NOT NULL,
    error_json TEXT, server_json TEXT NOT NULL, model_path TEXT, profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    dataset_version TEXT NOT NULL, prompt_version INTEGER NOT NULL, created_at INTEGER NOT NULL,
    started_at INTEGER, finished_at INTEGER);
  CREATE TABLE quality_items(run_id INTEGER NOT NULL REFERENCES quality_runs(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL, sample INTEGER NOT NULL, status TEXT NOT NULL, extracted TEXT, expected TEXT NOT NULL,
    tokens INTEGER, duration_ms INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(run_id, question_id, sample));
  ```
  ```ts
  export class QualityRunsRepo extends Context.Service<QualityRunsRepo, {
    readonly create: (input: NewQualityRun) => Effect.Effect<QualityRun>;
    readonly get: (id: number) => Effect.Effect<Option.Option<QualityRun>>;     // counts, score, interval, tokens computed from its items
    readonly list: Effect.Effect<ReadonlyArray<QualityRun>>;                     // newest first
    readonly items: (id: number) => Effect.Effect<ReadonlyArray<QualityItem>>;
    readonly putItem: (runId: number, item: QualityItem) => Effect.Effect<void>; // upsert (an error retried)
    readonly setStatus: (id: number, status: QualityRunStatus, options?: { readonly error?: { tag: string; message: string } | null;
      readonly datasetVersion?: string; readonly startedAt?: number; readonly finishedAt?: number | null }) => Effect.Effect<QualityRun>;
    readonly delete: (id: number) => Effect.Effect<boolean>;
    readonly stopOrphans: Effect.Effect<number>;   // preparing|running → interrupted, error 'interrupted (llama-webui stopped)'
  }>()('@llama-webui/app/server/quality/QualityRunsRepo') { static readonly layer }
  export class ServerLock extends Context.Service<ServerLock, {
    readonly registerBench: (busy: Effect.Effect<boolean>) => Effect.Effect<void>;
    readonly forBench: <A, E, R>(claim: Effect.Effect<A, E, R>) => Effect.Effect<A, E | QualityRunning, R>;
    readonly takeForQuality: Effect.Effect<void, QualityRunning | BenchRunning>;
    readonly releaseQuality: Effect.Effect<void>;
    readonly qualityRunning: Effect.Effect<boolean>;
  }>()('@llama-webui/app/server/runtime/ServerLock') { static readonly layer }
  ```
  `forBench` and `takeForQuality` run under one `Semaphore.make(1)` (`withPermits(1)`): the check of the other side
  and the take are one step. Messages: `QualityRunning` `A quality benchmark is running`; `BenchRunning` as today.
- Wiring: `QualityRunsRepo.layer` and `ServerLock.layer` join the bottom `mergeAll` of `Services` and of
  `ServicesWithoutBench`; `BenchRunner` takes `ServerLock`, calls `registerBench(busy)` at its build and wraps its
  `claim` in `lock.forBench(…)`; `busy` is **not** changed. `notBenchmarking` also fails `QualityRunning` when
  `lock.qualityRunning`.

- [ ] **Step 1: Failing tests**
  - Repo: create → get gives `preparing`, counts 0, score null; three items (correct, wrong, error) → counts and
    `score` 0.5 with its Wilson interval; `putItem` twice on one key keeps the second; `delete` cascades;
    `stopOrphans` turns `running` and `preparing` into `interrupted` and returns 2; a deleted profile sets
    `profile_id` null.
  - Lock: `takeForQuality` twice → the second `QualityRunning`; with a registered bench that is busy →
    `BenchRunning`; `forBench(claim)` while quality is held → `QualityRunning`, `claim` not run; after
    `releaseQuality`, `forBench` runs the claim; two `takeForQuality` forked at once → exactly one succeeds.
  - BenchRunner: `start` while the lock is held for quality → `QualityRunning`, no row written.
  - Supervisor routes: `POST /api/server/stop` while held → 409 `QualityRunning`.
- [ ] **Step 2–4:** fail, implement, pass (`pnpm exec vitest run app/server/quality app/server/runtime/ServerLock.test.ts app/server/bench app/server/supervisor`).
- [ ] **Step 5: Commit** `feat(quality): Store quality runs and keep them apart from benchmarks`.

### Task 6: The runner

**Files:**

- Create: `app/server/quality/QualityRunner.ts`, `app/server/quality/serverSnapshot.ts`
- Modify: `app/server/testing/llama.ts` (add `qualityStub`), `packages/webui-shared/src/ws.ts`
  (`quality-run`, `quality-progress`, `quality-deleted`), `app/server/App.ts` (runner beside `ChatRuns`),
  `app/server/testing/services.ts`, `app/server/runtime/Metrics.ts` (`QualityMetrics`: items by status, a counter)
- Test: `app/server/quality/QualityRunner.test.ts`

**Interfaces:**

- Consumes: Tasks 2–5; `chatTarget` (`app/server/chat/target.ts`), `props` (`app/server/llama/probes.ts`),
  `probeUrl` (`llamacpp-js/client`), `streamChat` (`app/server/llama/chatStream.ts`), `Supervisor.lastCommand`,
  `WsHub.publish`, `Shutdown.before`, `makeThrottle` (`app/server/bench/BenchRunner.ts`).
- Produces:
  ```ts
  // serverSnapshot.ts
  export const snapshotOf: Effect.Effect<QualityServer, ServerNotReady | QualityServerUnsupported, Supervisor | ProfilesRepo | Path | LlamaHttp>;
  export const sameConfig: (a: QualityServer, b: QualityServer) => boolean;
  // managed: same profileId and command (BuiltCommand.display); external: same props model_path, build_info,
  // default_generation_settings.n_ctx and .params. `/props` role 'router' → QualityServerUnsupported
  // ('An external llama-server in router mode is not supported: load one model').
  // testing/llama.ts
  export interface QualityStub { url; port; bodies(): unknown[]; props: (p: unknown) => void; }
  export const qualityStub: (options: { readonly props: unknown;
    readonly reply: (body: unknown) => { content: string; reasoning?: string; finishReason: 'stop' | 'length'; tokens: number; delayMs?: number } })
    => Effect.Effect<QualityStub, never, Scope.Scope>;   // /health, /props, concurrent streamed replies
  // QualityRunner.ts
  export class QualityRunner extends Context.Service<QualityRunner, {
    readonly start: (req: QualityRunRequest) => Effect.Effect<QualityRun, QualityRunning | BenchRunning | ServerNotReady | QualityServerUnsupported>;
    readonly resume: (id: number) => Effect.Effect<QualityRun, QualityRunning | BenchRunning | ServerNotReady | QualityServerUnsupported
      | QualityRunNotFound | QualityRunStillRunning | QualityNothingToResume | QualityConfigChanged>;
    readonly cancel: (id: number) => Effect.Effect<void, QualityRunNotFound | QualityRunNotRunning>;
    readonly live: Effect.Effect<QualityLive | null>;
    readonly current: Effect.Effect<number | null>;
  }>()('@llama-webui/app/server/quality/QualityRunner') {
    static readonly layerWith: (options: { readonly itemTimeout: Duration.Input; readonly liveThrottle: Duration.Input;
      readonly target?: Effect.Effect<Option.Option<ChatTarget>, never, …> }) => Layer<…>;
    static readonly layer;   // itemTimeout '30 minutes', liveThrottle '500 millis'
  }
  ```

Behaviour (the pattern of `BenchRunner`'s claim and fork, `conventions.md` › A claim that covers a request's work):
`start` takes the lock, snapshots the server, writes the run `preparing`, publishes `quality-run`, forks the work in
the layer's scope and answers the run; a failure before the fork releases the lock. The work: `load` the dataset (a
failure → `failed` with `{ tag, message }`), the first `size` questions × `samples` minus the items already stored
without `error`, `running` with `startedAt`, then `Effect.forEach(…, { concurrency })` where `concurrency` =
request's ?? `total_slots` ?? 1. Each item: check `chatTarget` against the snapshot (another profile or model →
the run `interrupted`, error `llama-server now runs another model or profile`), POST `{ messages: [{ role: 'user',
content: prompt }], stream: true, max_tokens, temperature?, seed? }`, gather `content`, the last `finish_reason` and
`timings.predicted_n`, under `itemTimeout` (past it: item `error`, `timed out`). `LlamaUnreachable` or
`LlamaStreamCut` → the whole run `interrupted` (`llama-server stopped during the run`), the in-flight items not
written; `LlamaHttpFailed`/`LlamaStreamFailed` → item `error` with its message. Content stored cut at 8 KiB.
`quality-progress` throttled; `quality-run` on every status change; at the end `done` with `finishedAt`, the lock
released in every case (`Effect.onExit`). Cancel and shutdown save first (`cancelled` / `interrupted`), then
interrupt the work. The layer's build runs `stopOrphans`.

- [ ] **Step 1: Failing tests** (`layer(…, { excludeTestServices: true })`, `qualityStub`, `QualityDatasets.layerFixed`
      with 6 invented questions)
  - A run of size 4 on a stub that answers `Answer: A` to all → `done`, counts 4, correct = the questions whose
    expected is A, `score` matches `runInterval`; `/props` `total_slots: 2` → never more than 2 requests at once.
  - `content: ''`, `reasoning: 'long thought'`, `finishReason: 'length'` → items `truncated` (Review Focus 1).
  - Props without `total_slots` → concurrency 1, run `done` (Review Focus 5).
  - Two `start` forked at once → one run, one `QualityRunning` (Review Focus 3).
  - The stub's port closes mid-run → `interrupted`, finished items kept; `resume` on the same stub → `done` without
    re-asking the kept questions (count the stub's bodies).
  - The target switches to another profile id after 2 items → `interrupted` with the reason; `resume` →
    `QualityConfigChanged` (Review Focus 2).
  - A reply slower than `itemTimeout: '200 millis'` → item `error` `timed out`, run `done`, `error` count 1.
  - `cancel` mid-run → `cancelled`, no item written after the cancel, lock released (a bench `start` is then accepted
    by the lock).
  - The dataset fails with `HfGated` → run `failed`, `error.tag === 'HfGated'`, lock released.
  - `Shutdown.run` mid-run → `interrupted`; a new layer on the same database finds no `running` run.
- [ ] **Step 2–4:** fail, implement, pass (`pnpm exec vitest run app/server/quality`).
- [ ] **Step 5: Commit** `feat(quality): Run quality benchmarks on the running llama-server`.

### Task 7: The API

**Files:**

- Modify: `packages/webui-shared/src/api/QualityApi.ts` (the group), `packages/webui-shared/src/api/Api.ts` (`.add(QualityApi)`
  after `TuningApi`), `packages/webui-shared/src/index.ts`
- Create: `app/server/quality/http.ts`, `app/server/quality/estimate.ts`
- Modify: `app/server/http/HttpLive.ts` (`QualityHandlers` in `ApiRoutes`)
- Test: `app/server/quality/http.test.ts`, `app/server/quality/estimate.test.ts`

**Interfaces:**

- Endpoints (OpenAPI `summary` + `description` each, group title `Quality benchmarks`):
  - `GET /api/quality/benchmarks` → `Array<{ id: QualityBenchmark; label; sizes; defaultSize; gated: boolean;
    dataset: 'cached' | 'download' | 'token-required' }>` (`token-required` = gated and `hfToken` finds none).
  - `GET /api/quality/runs` → `{ runs: Array<QualityRun>; live: NullOr(QualityLive) }`.
  - `POST /api/quality/runs` payload `QualityRunRequest` → `QualityRun` 202; errors of `start` plus `RequestInvalid`
    when `size` is not one of the benchmark's sizes (`size must be one of 50, 100, 198`).
  - `GET /api/quality/runs/:id` → `{ run: QualityRun; items: Array<QualityItem> }`, 404 `QualityRunNotFound`.
  - `POST /api/quality/runs/:id/cancel` → 204; `POST /api/quality/runs/:id/resume` → `QualityRun` 202.
  - `DELETE /api/quality/runs/:id` → 204, 409 `QualityRunStillRunning`, publishes `quality-deleted`.
  - `GET /api/quality/compare?a=&b=` (query `IdParam`-like strings) → `QualityComparison`; 404 when a run is
    missing; 409 `QualityNotComparable` (`Runs of different benchmarks or prompts cannot be compared`).
  - `GET /api/quality/estimate?benchmark=&size=&samples=` → `{ requests: Int; tokensPerAnswer: Finite;
    tokensPerSecond: NullOr(Finite); seconds: NullOr(Int) }`.
- `estimate.ts`: `estimateOf(input: { requests; previous: ReadonlyArray<QualityRun>; benchTg: number | null;
  defaultTokens: number }) => QualityEstimate` (pure): the newest `done` run of the benchmark on the target's model
  gives tokens per answer (`tokens / done`) and throughput (`tokens / (finishedAt − startedAt)`); else
  `defaultTokens` (MCQ 1,500) and `benchTg` × concurrency of the newest `ok` bench run of the model; none → null.

- [ ] **Step 1: Failing tests** over raw HTTP and the typed client (`send` as in `profiles/http.test.ts`):
      `GET /benchmarks` without token → GPQA `token-required`; `POST /runs` with `size: 7` → 400 `RequestInvalid`;
      `POST /runs` without server → 409 `ServerNotReady`; with `qualityStub` → 202 `preparing`, then
      `GET /runs/:id` `done`; `DELETE` of a running run → 409; `compare` of two stored runs → the comparison of
      `compareRuns`; `compare` across benchmarks → 409; estimate cases of `estimateOf` (pure).
- [ ] **Step 2–4:** fail, implement, pass (`pnpm exec vitest run app/server/quality packages/webui-shared/src/api`).
      `packages/webui-shared/src/api/openapi.test.ts` must pass (annotations).
- [ ] **Step 5: Commit** `feat(quality): Expose quality benchmarks over the API`.

### Task 8: Contract, lifecycle and the profiling table

**Files:**

- Modify: `app/server/contract/cases.ts`, `app/server/contract/golden.json` (regenerated), `app/server/lifecycle.test.ts`,
  `scripts/profiling/affected.ts`

- [ ] **Step 1: Contract cases** (`add` in `cases()`): success `GET /api/quality/benchmarks`, `GET /api/quality/runs`,
      `GET /api/quality/estimate?benchmark=mmlu-pro&size=200&samples=1`; refusal `POST /api/quality/runs (no server)`,
      `GET /api/quality/compare?a=1&b=2 (no such run)`, `POST /api/quality/runs (size not offered)` (400 from the handler, through `requestInvalid` of `api/errors.ts`).
- [ ] **Step 2:** `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts`, read the diff (only the
      new cases, the OpenAPI document and the new error tags on bench/server endpoints change).
- [ ] **Step 3: Lifecycle case** `SIGTERM during a quality run saves it interrupted`: seed
      `<dataDir>/quality/mmlu-pro/<v>.json` with 20 invented questions, start the fake llama-server (`startFakeThrough`)
      with replies slow enough (`FAKE_*` delay variable of `testdata/fake/fake-llama-server.ts`; add one if missing),
      `POST /api/quality/runs` size 200 → wait for ≥ 1 item, SIGTERM → exit 0 within 2 s; a new launch on the same
      folder shows the run `interrupted` with its finished items.
- [ ] **Step 4:** `AFFECTED`: `{ path: 'app/server/quality/', moves: ['wire', 'api'] }`;
      `pnpm exec vitest run scripts/profiling/affected.test.ts` passes.
- [ ] **Step 5:** `pnpm exec vitest run app/server/lifecycle.test.ts app/server/contract` pass.
- [ ] **Step 6: Commit** `test(quality): Cover quality runs in the contract and lifecycle suites`.

### Task 9: Docs and the full check

**Files:**

- Create: `site/content/developers/server/quality.mdx` (+ entry in `site/content/nav.ts`)
- Modify: `site/content/developers/api/websocket.mdx` (three messages), `site/content/developers/server/database.mdx`
  (two tables, migration 0019), `site/content/developers/llamacpp-js.mdx` (`finish_reason`),
  `site/content/developers/architecture.mdx` (tiers: `ServerLock`, `QualityRunsRepo` at the bottom, `QualityRunner`
  beside `ChatRuns`), `site/content/developers/server/bench.mdx` and `supervisor.mdx` (the `QualityRunning` refusal),
  `site/content/developers/contributing/workflow.mdx` (row `app/server/quality/` → `/developers/server/quality/`),
  `CLAUDE.md` (server map: shutdown steps, the reload line, `Services`), `docs/superpowers/poc-effect/conventions.md`
  (the tiers list)

- [ ] **Step 1:** write `quality.mdx`: the datasets and their pinning, the order and sizes, prompts and extraction,
      statuses, the lock, the run's life, the statistics, the API and `/ws`; front matter `title` + `description`.
- [ ] **Step 2:** update the other pages listed above.
- [ ] **Step 3:** `pnpm lint && pnpm check && pnpm test` → all green, `pnpm check 2>&1 | grep -c 'effect('` → 0;
      `pnpm site:build && pnpm --dir site check-links` → no broken link.
- [ ] **Step 4: Commit** `docs(quality): Document the quality benchmark engine`.
- [ ] **Step 5:** `get_change_risk(revspec="master..HEAD")` (Repowise); then hand over to
      superpowers:finishing-a-development-branch (PR titled `feat: Quality benchmarks, engine and multiple choice (#178)`,
      body ending with the Claude Code line).
