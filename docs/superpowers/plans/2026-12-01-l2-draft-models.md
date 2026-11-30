# L2: draft models (#174) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A draft model and the speculative decoding types are fields of a profile, a run and a sweep, and a draft
GGUF (`mtp-`, `dflash-`, `eagle3-`, `dspark-`) is recognised in the models list and in the download drawer.

**Architecture:** The detection is one pure function of the file name in `llamacpp-js`, used by the scan, the Hub
listing and the web. A profile gains `draft` and `specType`, stored in two new columns (migration 18 moves `-md` and
`--spec-type` out of the stored arguments) and emitted by the supervisor; both flags become reserved. A run, a sweep
and an estimate mirror the projector's plumbing with `draftPath` (and `specType` for a run).

**Tech Stack:** `node:test` (`llamacpp-js`), Effect `Schema` (shared), Effect services and `effect/sql` (server),
React 19 + zustand (web), Vitest and `@effect/vitest`.

**Spec:** `docs/superpowers/specs/2026-11-30-tuning-presets-design.md` (section "L2").

## Global Constraints

- Read `app/node_modules/effect/CLAUDE.md` completely before writing Effect code, and
  `docs/superpowers/poc-effect/conventions.md` before touching `app/server/`.
- UI text, server messages, comments, test names and commits are in English.
- A test written for this issue ends its name with `(#174)`.
- `packages/llamacpp-js` keeps its rules: no dependency, no `node:*` outside `src/node.ts`, one export per module in
  `package.json`, tests under `tests/` on `node:test`.
- Never change a migration that has shipped: the lot adds `0018_profiles_draft` and touches none of the 17 others.
- No `fetch`, `node:*`, timers or `JSON` in `app/server/` (the Effect language service refuses them).
- No sorting of object keys, type members or JSX attributes.
- A test port is never 7860, 7861 or 8080; no test and no check uses the everyday instance or the GPUs.
- Green before the pull request: `pnpm lint`, `pnpm check` (no `effect(` line), `pnpm test`.
- No screenshot retake for this lot (two more fields on existing forms, one more tab).

## What was checked before planning

On llama.cpp `779b413a6` (2026-11-30), the build this machine runs:

- `common/download.cpp:697-701` pairs a sidecar by a substring of the repository path: `mtp-`, `dflash-`, `eagle3-`,
  `dspark-`. `common/arg.cpp:565-582` infers the type in the order mtp, dspark, dflash, eagle3.
- `--spec-type` lists `none, draft-simple, draft-eagle3, draft-mtp, draft-dflash, draft-dspark, draft-dflash2,
  draft-lilicorr, ngram-simple, ngram-map-k, ngram-map-k4v, ngram-mod, ngram-cache`; several occurrences add up.
  The draft file is `--spec-draft-model, -md, --model-draft`. `llama-bench` has no draft flag.
- Without `--spec-type`, llama-server reads the type from the draft's header for an MTP head and a `dflash`
  architecture only (`common_speculative_types_from_gguf`); an EAGLE3 draft and a sharded draft need the flag.
- Two real heads (`mtp-Qwen3.8-27B-Q4_0.gguf`, `mtp-Qwen3.8-Flash-Next-Q4_K_M.gguf`) and the full model next to the
  first one were read: all three say `general.type = model`, the same architecture, the same `block_count` and
  `nextn_predict_layers = 1`, and all carry `blk.<last>.nextn.*` tensors. The head only lacks the other blocks. The
  header cannot tell a head from a full model without counting blocks: the file name is the rule, as in llama.cpp.

## Decisions this plan adds to the spec

1. **Detection on the base name, at a boundary, whatever the case.** `(^|[-_.])mtp-` on the file's base name, not a
   substring of the whole path: a folder named `mtp-heads/` does not turn its files into drafts, `smtp-x.gguf` is not
   one. A name with `mmproj` is a projector first.
2. **`specType` on a run and a sweep too.** `--spec-type` becomes reserved, and "Other server flags" refuses reserved
   flags: without the field a server run could not ask for `draft-eagle3`.
3. **A profile file with `-md` in its arguments is refused at import** with the reserved-flag message, as any reserved
   flag is. Only migration 18 moves stored flags.
4. **A detected draft leaves the Models tab and the model picker**; the draft picker lists the detected drafts first,
   then every regular model (`draft-simple`).
5. **Picking a draft fills an empty spec type**: `draft-<type>` for a detected draft, `draft-simple` otherwise.
6. **Not in this lot**: an "also download the draft" checkbox, a draft paired automatically by "Create profile".
7. **`schema_version` becomes 18.** An earlier version still opens the file (it runs the migrations after its own,
   there are none, and ignores the two columns).

## Review Focus

1. A profile stored with `-md` or `--spec-type` in its arguments (space and `=` forms, several occurrences, a dangling
   `-md` at the end) still starts with the same command after the migration, and saves again. Test in Task 3.
2. A model summary cached before this lot has no `draftType`: it must be read again, not listed without one. Test in
   Task 5.
3. A run or a sweep stored before this lot (no `draftPath`, no `specType` in its `spec_json`) still lists, restarts
   and resumes. Test in Task 2.
4. A draft outside the models folder that no profile uses is refused (403) on an estimate and a run, as a projector
   is; one a profile names as its draft is allowed. Tests in Tasks 4 and 6.
5. Deleting a file a profile uses as its draft: the profile is listed with the role `draft`, and the running server
   that opened it blocks the deletion. Test in Task 4.
6. A spec type typed with a space, an upper-case letter or a trailing comma: an error on the field, and no sweep
   launched from the Tuning page. Tests in Tasks 2 and 8.

---

### Task 1: draft detection in `llamacpp-js`

**Files:**

- Create: `packages/llamacpp-js/src/drafts.ts`, `packages/llamacpp-js/tests/drafts.test.ts`
- Modify: `packages/llamacpp-js/package.json` (export `./drafts`), `packages/llamacpp-js/src/index.ts`,
  `packages/webui-shared/src/index.ts`

**Interfaces:**

- Produces:

```ts
/** In the order llama.cpp infers a type (common/arg.cpp): the first that matches wins. */
export const DRAFT_TYPES = ['mtp', 'dspark', 'dflash', 'eagle3'] as const;
export type DraftType = (typeof DRAFT_TYPES)[number];
/** The draft type a GGUF's name announces (its base name, any case, `<type>-` at the start or after `-`, `_`, `.`). */
export function draftTypeOf(file: string): DraftType | null;
/** The `--spec-type` a draft file calls for: `draft-<type>`, `draft-simple` for a regular model. */
export function specTypeFor(draft: DraftType | null): string;
/** The types the installed llama-server lists for `--spec-type`, without `none`; empty when it has no such flag. */
export function specTypeChoices(catalog: FlagCatalog): string[];
```

- `packages/webui-shared/src/index.ts` re-exports by name (not `export *`: Task 2 adds a `DraftType` schema):
  `export { DRAFT_TYPES, draftTypeOf, specTypeChoices, specTypeFor } from 'llamacpp-js/drafts';`

- [ ] **Step 1: Write the failing tests** (`tests/drafts.test.ts`, `node:test` + `node:assert/strict`)

```ts
test('a draft is recognised by its file name (#174)', () => {
  assert.equal(draftTypeOf('MTP/mtp-Qwen3.8-27B-Q4_0.gguf'), 'mtp');
  assert.equal(draftTypeOf('dflash-Model-Q8_0.gguf'), 'dflash');
  assert.equal(draftTypeOf('eagle3-Model.gguf'), 'eagle3');
  assert.equal(draftTypeOf('dspark-Model.gguf'), 'dspark');
  assert.equal(draftTypeOf('MTP-Model.gguf'), 'mtp');
  assert.equal(draftTypeOf('Model-mtp-Q4_0.gguf'), 'mtp');
  assert.equal(draftTypeOf('dspark-dflash-Model.gguf'), 'dspark');
});

test('a regular model, a projector and a folder name are not drafts (#174)', () => {
  assert.equal(draftTypeOf('Qwen3.8-27B-UD-Q4_K_XL.gguf'), null);
  assert.equal(draftTypeOf('mtp-heads/Model-Q4_K_M.gguf'), null);
  assert.equal(draftTypeOf('smtp-Model.gguf'), null);
  assert.equal(draftTypeOf('mmproj-mtp-Model-F16.gguf'), null);
});

test('the spec type a draft calls for (#174)', () => {
  assert.equal(specTypeFor('mtp'), 'draft-mtp');
  assert.equal(specTypeFor('eagle3'), 'draft-eagle3');
  assert.equal(specTypeFor(null), 'draft-simple');
});

test('the spec types come from the --help of the installed build (#174)', () => {
  const flag = { names: ['--spec-type'], value: 'none,draft-simple,draft-mtp,ngram-mod', help: '', section: '' };
  assert.deepEqual(specTypeChoices(catalogFrom([flag])), ['draft-simple', 'draft-mtp', 'ngram-mod']);
  assert.deepEqual(specTypeChoices(catalogFrom([])), []);
  assert.deepEqual(specTypeChoices(catalogFrom([{ names: ['--spec-type'], help: '', section: '' }])), []);
});
```

- [ ] **Step 2: Run them, expect a failure** — `pnpm --filter llamacpp-js test` → `Cannot find module …/drafts.ts`.
- [ ] **Step 3: Implement `drafts.ts`**, add the export to `package.json`, to `src/index.ts` and to the shared index.
- [ ] **Step 4: Run** — `pnpm --filter llamacpp-js test` → all pass, `tests/package.test.ts` included (one export per
      module, no state at load).
- [ ] **Step 5: Commit** — `feat: Recognise draft models by their file name (#174)`.

---

### Task 2: shared schemas

**Files:**

- Modify: `packages/webui-shared/src/models.ts`, `profile.ts`, `bench.ts`, `hf.ts`, `tuning.ts`,
  `api/TuningApi.ts`, `api/ProfilesApi.ts` (the reserved flags of its description), `index.ts`
- Test: `packages/webui-shared/src/profile.test.ts`, `bench.test.ts`, `sweep.test.ts`, `api/openapi.test.ts` (run)

**Interfaces:**

- Consumes: `DRAFT_TYPES` (Task 1).
- Produces:
  - `models.ts`: `DraftType = Schema.Literals(DRAFT_TYPES)` (identifier `DraftType`);
    `ModelSummary.draftType: Schema.NullOr(DraftType)` (required key: an old cache entry must not decode);
    `ModelRole = Schema.Literals(['model', 'mmproj', 'draft'])` (identifier `ModelRole`), the type of
    `ModelProfileUse.role`.
  - `profile.ts`: `RESERVED_FLAGS` gains `'-md', '--model-draft', '--spec-draft-model', '--spec-type'`;
    `SpecType` = a string matching `/^[a-z0-9]+(?:-[a-z0-9]+)*(?:,[a-z0-9]+(?:-[a-z0-9]+)*)*$/`, message
    `expected types separated by commas (draft-mtp,ngram-mod)`;
    `specTypeIssue(text: string): Option.Option<string>` (that message, or none);
    `ProfileInput.draft: Schema.optionalKey(Schema.String)` (description `Optional draft model path for speculative
    decoding (-md).`), `ProfileInput.specType: Schema.optionalKey(SpecType)` (description `Speculative decoding
    types (--spec-type), separated by commas.`); `storedFields.draft` and `storedFields.specType` as optional strings
    without rule. The two descriptions that list the reserved flags (`profile.ts`, `ProfilesApi.ts`) list the four
    new ones.
  - `bench.ts`: `benchSpecBase.draftPath: Schema.NullOr(Schema.String)` and
    `benchSpecBase.specType: Schema.NullOr(SpecType)`, both defaulting to `null`; the same two keys in
    `storedSpecBase` without rule, defaulting to `null` when decoding; `BenchDraft.draftPath: NullOr(String)`,
    `BenchDraft.specType: NullOr(String)`.
  - `hf.ts`: `HfVariant.draftType: Schema.NullOr(DraftType)`; `HfRepo.drafts: Schema.Array(HfVariant)` (comment
    `Draft models (mtp-, dflash-, eagle3-, dspark-), smallest first.`).
  - `tuning.ts`: `EstimateRequest.draftPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey)`.
  - `api/TuningApi.ts`: `DraftNotFound` (404, description `DraftNotFound: The specified draft model file does not
    exist.`), listed wherever `ProjectorNotFound` is, exported from `index.ts`.

- [ ] **Step 1: Write the failing tests**, with the Exit decoders the neighbouring tests use (no `decodeUnknownSync`):
  - `profile.test.ts`, `a profile takes a draft model and its speculative types (#174)`: an input with
    `draft: 'MTP/mtp-a.gguf'`, `specType: 'draft-mtp,ngram-mod'` decodes with both; without them the keys are absent.
  - `profile.test.ts`, `the draft flags are reserved (#174)`: `args: ['-c', '4096', '-md', 'a.gguf']` fails at path
    `['args', 2]` with `-md is managed by llama-webui (use the profile fields)`; `--model-draft=a.gguf`,
    `--spec-draft-model` and `--spec-type=draft-mtp` fail the same way under their own name.
  - `profile.test.ts`, `a spec type is a list of names separated by commas (#174)`: `'draft-mtp'` and
    `'draft-mtp,ngram-map-k4v'` pass; `''`, `'draft-mtp, ngram-mod'`, `'Draft-MTP'`, `'draft-mtp,'` and `'none;x'` fail
    with `expected types separated by commas (draft-mtp,ngram-mod)`; `specTypeIssue` gives the same answers.
  - `bench.test.ts`, `a run stored before draft models still decodes (#174)`: a stored bench spec and a stored sweep
    spec without `draftPath` and `specType` decode with both `null`; a `BenchSpec` without them too.
  - `bench.test.ts`, `a server run refuses a draft flag among its other flags (#174)`: `serverArgs: ['-md', 'a.gguf']`
    fails at `['serverArgs', 0]` with the reserved message.
- [ ] **Step 2: Run** — `pnpm exec vitest run packages/webui-shared` → the new tests fail.
- [ ] **Step 3: Implement the schemas above.**
- [ ] **Step 4: Run** — `pnpm exec vitest run packages/webui-shared` → green, `api/openapi.test.ts` included (a new
      field without the annotation it asks for fails there: add it). `pnpm check` fails in `app/` until Tasks 3 to 8:
      expected, each of them ends green on its own project.
- [ ] **Step 5: Commit** — `feat: Draft model and speculative types in the shared schemas (#174)`.

---

### Task 3: migration 18 and the profiles repository

**Files:**

- Modify: `app/server/db/migrations.ts`, `app/server/profiles/ProfilesRepo.ts`, `app/server/db/Db.test.ts`,
  `app/server/profiles/ProfilesRepo.test.ts`

**Interfaces:**

- Produces: columns `profiles.draft_path TEXT` and `profiles.spec_type TEXT`; `ProfilesRepo` reads and writes
  `Profile.draft` and `Profile.specType` (a NULL column gives no key, as `mmproj`).
- `0018_profiles_draft` is an `Effect` like `rebuild`: two `ALTER TABLE profiles ADD COLUMN`, then one `UPDATE` per
  profile whose arguments change. Its argument rule is a private function of `migrations.ts`, frozen with it:

```ts
/** Frozen with migration 18: what `-md` and `--spec-type` in stored arguments become. */
const liftDraft = (args: ReadonlyArray<string>): { args: Array<string>; draft: string | null; specType: string | null }
```

- `-md`, `--model-draft`, `--spec-draft-model`: as `flag value` (two tokens) or `flag=value`. Every occurrence
  leaves the arguments; the value of the last one is the draft.
- `--spec-type value` and `--spec-type=value`: every occurrence leaves; the values are joined by `,` in order.
- A flag that is the last token (no value) stays where it is. An empty value leaves with its flag and sets nothing.
- A row whose `args_json` is not a JSON array of strings is left as it is (decode with
  `Schema.fromJsonString(Schema.Array(Schema.String))`, never `JSON`).

- [ ] **Step 1: Write the failing tests** in `Db.test.ts`
  - New, `a profile's draft flags move from its arguments to its fields (#174)`: on a copy of `legacy-v17.sqlite`
    opened raw, insert four profiles, then open it with the app and read `args_json`, `draft_path`, `spec_type`:

    | `args_json` before                                                                                                  | `args_json` after           | `draft_path` | `spec_type`           |
    | ------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------ | --------------------- |
    | `["-c","4096","-md","a.gguf","--spec-type","draft-mtp","--model-draft=b.gguf","--spec-type=ngram-mod","-ngl","99"]` | `["-c","4096","-ngl","99"]` | `b.gguf`     | `draft-mtp,ngram-mod` |
    | `["--spec-draft-model","c.gguf"]`                                                                                   | `[]`                        | `c.gguf`     | NULL                  |
    | `["-c","8192","-md"]`                                                                                               | `["-c","8192","-md"]`       | NULL         | NULL                  |
    | `["--jinja"]`                                                                                                       | `["--jinja"]`               | NULL         | NULL                  |

  - Changed, `a new database gets the schema of the Nitro server` becomes `a new database and a database of the Nitro
    server brought up to date have the same schema`: both sides opened with the app.
  - Changed, `a database of the Nitro server is recognised…`: 18 migrations recorded, the last
    `{ migration_id: 18, name: 'profiles_draft' }`, its rows intact apart from the two NULL columns of each profile.
  - Changed: the two `schema_version` assertions expect 18.
- [ ] **Step 2: Write the failing test** in `ProfilesRepo.test.ts`, `a profile keeps its draft model and its spec type
      (#174)`: `create` with `draft: 'MTP/mtp-a.gguf'`, `specType: 'draft-mtp'`, then `get`, `update` without them
      (both keys gone), `duplicate` (both copied), `importMany`.
- [ ] **Step 3: Run** — `pnpm exec vitest run app/server/db app/server/profiles` → the new and changed tests fail.
- [ ] **Step 4: Implement** the migration (its comment says what it moves and why; the comment above `MIGRATIONS`
      says "the 17 migrations of the Nitro server, then the Effect server's") and the repository (`Row`, `fromRow`,
      `columns`).
- [ ] **Step 5: Run** — the same command → green; `pnpm exec vitest run app/server/lifecycle.test.ts` → green (a data
      directory of the Nitro server still opens).
- [ ] **Step 6: Commit** — `feat: Store a profile's draft model and spec type (#174)`.

---

### Task 4: the command, the allowed paths and the usage of a file

**Files:**

- Modify: `app/server/supervisor/command.ts`, `app/server/models/allowedPath.ts`, `app/server/models/usage.ts`
- Test: `app/server/supervisor/command.test.ts`, `app/server/models/http.test.ts`, and the test that covers
  `checkModelPath` today (find it by `Outside the models folder`)

**Interfaces:**

- Produces:
  - `profilePaths(…)` takes `Pick<Profile, 'model' | 'mmproj' | 'draft' | 'cwd'>` and returns
    `{ cwd, model, mmproj, draft: string | null }` (the draft resolved from the profile's folder, as the projector).
  - `commandOf` emits, between the projector and the profile's arguments: `-md <draft, ~ expanded>` when the profile
    has a draft, then `--spec-type <specType>` when it has one. Order of a full command:
    `<binary> -m <model> -mm <mmproj> -md <draft> --spec-type <types> <args…> [-lv 4] --host … --port … --metrics
    --slots --props`.
  - `checkModelPath`: the draft of a profile opens its path, as its model and its projector do.
  - `checkModelPaths(files: { modelPath; mmprojPath?; draftPath? })` checks the three.
  - `modelUsage`: role `'draft'` for a profile that opens the file as its draft (checked after model and projector);
    the running profile blocks the deletion when its draft is the file.

- [ ] **Step 1: Write the failing tests**
  - `command.test.ts`, `a profile's draft model and spec type are in the command (#174)`: profile
    `{ model: 'm.gguf', mmproj: 'p.gguf', draft: '~/d/mtp-m.gguf', specType: 'draft-mtp,ngram-mod', args: ['-c',
    '4096'] }` with home `/home/u` → `display` contains
    `-m m.gguf -mm p.gguf -md /home/u/d/mtp-m.gguf --spec-type draft-mtp,ngram-mod -c 4096`; a profile with neither
    has no `-md` and no `--spec-type`; `profilePaths` resolves a relative draft against the profile's `cwd`.
  - `models/http.test.ts`, `a profile that opens a file as its draft is listed with that role (#174)`: usage of the
    file gives `{ id, name, role: 'draft' }`; with that profile running, `blocked` is the running-server message and
    `DELETE /api/models` answers 409 `ModelInUse`.
  - `a draft named by a profile is an allowed path (#174)`: a `.gguf` outside the models folder is refused, then
    allowed once a profile names it as its `draft`.
- [ ] **Step 2: Run** — `pnpm exec vitest run app/server/supervisor app/server/models` → the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — the same command → green.
- [ ] **Step 5: Commit** — `feat: Launch llama-server with a profile's draft model (#174)`.

---

### Task 5: the scan and the Hub listing

**Files:**

- Modify: `app/server/models/scan.ts` (`toSummary`), `app/server/tuning/setup.ts` (the count of models),
  `app/server/hf/variants.ts`, `app/server/hf/repo.ts`, `packages/webui-shared/src/setup.ts` (the comment of `count`)
- Test: `app/server/models/scan.test.ts`, `app/server/hf/variants.test.ts`, `app/server/hf/repo.test.ts`,
  `app/server/tuning/setup.test.ts`

**Interfaces:**

- Consumes: `draftTypeOf` (Task 1), `ModelSummary.draftType`, `HfVariant.draftType`, `HfRepo.drafts` (Task 2).
- Produces:
  - `toSummary`: `draftType` is `null` for a projector, `draftTypeOf(relPath)` otherwise.
  - The setup's model count leaves detected drafts out, as it leaves projectors out.
  - `groupRepoFiles(files)` returns `{ variants, projectors, drafts }`: `variants` holds the models without a draft
    type, `drafts` those with one, each smallest first. A draft can be queued for download like a projector (`repo.ts`
    finds a key among the three lists).

- [ ] **Step 1: Write the failing tests**
  - `scan.test.ts`, `a draft is listed with its type (#174)`: a models folder with `m/Model-Q4_K_M.gguf` and
    `m/MTP/mtp-Model-Q4_0.gguf` (the fixture GGUF the file already uses, copied under both names) → `draftType` `null`
    and `'mtp'`.
  - `scan.test.ts`, `a summary cached before draft types is read again (#174)`: put a `model_cache` row for the file
    with the current stamp and a `summary_json` without `draftType`; the scan answers an entry with `draftType`, and
    the row now carries it.
  - `variants.test.ts`, `draft models are kept apart from the models (#174)`: files `Model-Q4_K_M.gguf`,
    `mmproj-Model-F16.gguf`, `MTP/mtp-Model-Q4_0.gguf`, `dflash-Model-00001-of-00002.gguf`,
    `dflash-Model-00002-of-00002.gguf` → one variant, one projector, two drafts (`mtp`, then the `dflash` shard set
    as one draft of two files), every `draftType` set.
  - `repo.test.ts`, `a draft of the repository can be queued (#174)`: the key of a draft is accepted where an unknown
    key is refused.
  - `setup.test.ts`: the count ignores a detected draft.
- [ ] **Step 2: Run** — `pnpm exec vitest run app/server/models app/server/hf app/server/tuning/setup.test.ts` → the
      new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — the same command → green.
- [ ] **Step 5: Commit** — `feat: List draft models in the scan and the Hub repository (#174)`.

---

### Task 6: runs, sweeps and the estimate

**Files:**

- Modify: `app/server/bench/execute.ts`, `BenchRunner.ts`, `toProfile.ts`, `http.ts`,
  `app/server/tuning/models.ts`, `inputs.ts`, `estimate.ts`, `placement.ts`, `space.ts`, `http.ts`,
  `app/server/testing/bench.ts` (defaults `draftPath: null`, `specType: null`)
- Test: `app/server/bench/execute.test.ts`, `BenchRunner.test.ts`, `http.test.ts`, the tests of `toProfile.ts`,
  `app/server/tuning/estimate.test.ts`, `http.test.ts`; the fixtures of `checks`, `match`, `placement`, `reads`,
  `space` gain `draftBytes: 0`

**Interfaces:**

- Consumes: `Profile.draft`, `Profile.specType`, `profilePaths().draft`, `checkModelPaths` (Tasks 3 and 4),
  `DraftNotFound` (Task 2).
- Produces:
  - A server run launches llama-server with the run's draft and spec type (through the profile `commandOf` builds). A
    llama-bench run ignores both: llama-bench has no draft flag.
  - `RunFiles = Pick<BenchSpec, 'modelPath' | 'mmprojPath' | 'draftPath'>`: the draft is one of the files a run reads
    (`runner.files`, so a deletion is refused meanwhile) and a missing one refuses the run with `BenchFileMissing`
    `Draft model not found: <path>`.
  - `sweepRunSpec` carries the sweep's `draftPath` and `specType` to each item and validation run.
  - `profileInputOf`: the draft written like the projector (relative to the models folder when it is in it), the spec
    type copied. `fromProfile`: `draftPath` resolved like `mmprojPath`, `specType: profile.specType ?? null`.
  - `tuning/models.ts`: `draftBytes(path)` — 0 without a draft, `DraftNotFound` (`Draft model not found`) when it is
    not a file — sharing its body with `mmprojBytes`.
  - `loadTuningInputs(files: { modelPath; mmprojPath?; draftPath? })` returns `{ model, mmproj, draft, hw }`.
  - `draftBytes: number` on the inputs of `estimate`, `placement` and `planSweep`, added where `mmprojBytes` is: on
    the first card with the compute buffers (`estimate.ts` `tsOf`, `placement.ts` `extras`). The draft's own KV cache
    and its devices (`-devd`, `-ngld`) are not modelled.

- [ ] **Step 1: Write the failing tests**
  - `execute.test.ts`, `a server run launches its draft model (#174)`: a spec with `draftPath: '/m/mtp-a.gguf'`,
    `specType: 'draft-mtp'` → the command contains `-md /m/mtp-a.gguf --spec-type draft-mtp`; the same spec with
    `kind: 'bench'` contains neither.
  - `BenchRunner.test.ts`, `a run without its draft model is refused (#174)`: `BenchFileMissing`, message
    `Draft model not found: <path>`; and `a sweep gives its draft model to every run (#174)` on `sweepRunSpec`.
  - `bench/http.test.ts`, `a draft outside the models folder is refused (#174)`: 403 `ModelPathRefused`.
  - `toProfile` tests, `a profile created from a run keeps its draft model (#174)`: `draft` relative to the models
    folder, `specType` copied; `fromProfile` of a profile with both gives them back, the path absolute.
  - `estimate.test.ts`, `a draft model takes its size on the first card (#174)`: the same input with `draftBytes` of
    2 GiB uses 2 GiB more on the first card than with 0, and what fitted exactly no longer does.
  - `tuning/http.test.ts`, `an estimate with a missing draft is a 404 (#174)`: `DraftNotFound`, `Draft model not
    found`; a draft outside the models folder is a 403.
- [ ] **Step 2: Run** — `pnpm exec vitest run app/server/bench app/server/tuning` → the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — the same command → green; `pnpm --filter ./app exec tsc -p server` → no error, no `effect(`
      line.
- [ ] **Step 5: Commit** — `feat: Draft model on runs, sweeps and the estimate (#174)`.

---

### Task 7: profiles, models and the download drawer (web)

**Files:**

- Create: `app/src/components/args/SpecTypeField.tsx`, `app/src/components/args/specType.ts`,
  `app/src/components/args/specType.test.ts`
- Modify: `app/src/lib/models.ts`, `app/src/lib/models.test.ts`, `app/src/features/models/ModelPicker.tsx`,
  `ModelsPage.tsx`, `DeleteModelPopover.tsx`, `hf/RepoView.tsx`, `hf/QueueList.tsx`,
  `app/src/features/profiles/draft.ts`, `draft.test.ts`, `errors.ts`, `ProfileForm.tsx`

**Interfaces:**

- Consumes: Tasks 1 and 2.
- Produces:

```ts
// app/src/lib/models.ts
export type PickerKind = 'model' | 'mmproj' | 'draft';
export type ModelsTab = 'model' | 'mmproj' | 'draft' | 'all';
/** The files a picker offers: models without a draft type, projectors, or the detected drafts then the models. */
export function pickerItems(models: ReadonlyArray<ModelEntry>, kind: PickerKind): Array<{ ok: true } & ModelSummary>;
/** Whether the Models page lists `m` under `tab`; an unreadable file is under every tab. */
export function inTab(m: ModelEntry, tab: ModelsTab): boolean;

// app/src/components/args/specType.ts
/** `text` (types separated by commas) with `type` added at the end, or removed when it is there. */
export function toggleSpecType(text: string, type: string): string;

// app/src/components/args/SpecTypeField.tsx
export function SpecTypeField(props: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  /** An error from the store or the server; the field shows its own (`specTypeIssue`) first. */
  error?: string | undefined;
}): JSX.Element;

// ModelPicker
export function ModelPicker(props: { kind: PickerKind; onSelect: (path: string, draftType: DraftType | null) => void });
```

- `SpecTypeField`: a monospace input (placeholder `draft-mtp,ngram-mod`) in an `InputGroup`, with a
  `DropdownMenu` of checkbox items, one per `specTypeChoices(catalog)` (`useFlags`), each calling
  `toggleSpecType`; no menu button without a catalogue or without choices. Aria label of the button: `Choose
  speculative decoding types`.
- `ModelPicker` with `kind="draft"`: label `Choose a draft model`, placeholder `Search draft models…`, a `Badge`
  with the type on a detected draft.
- `ProfileForm`: the form state (`Draft` of `draft.ts`: the typed fields, not a draft model) gains `draft` and
  `specType`; two fields after the projector, `Draft model` (placeholder `optional`) and `Speculative decoding`
  (hint `Types for --spec-type, separated by commas. Empty: none.`). Picking a draft writes its path like the
  projector's and, when the spec type is empty, fills it with `specTypeFor(draftType)`. Saving is blocked while
  `specTypeIssue` reports; an empty field is left out of the input. `errors.ts` knows the two fields.
- `ModelsPage`: a `Drafts` tab between `Projectors` and `All` (`inTab`); a detected draft has a `Badge` with its
  type, and where a row or the detail dialog offers an action for a model and not for a projector (create a
  profile, benchmark, tune), a detected draft is treated as the projector is.
- `DeleteModelPopover`: `(as its draft model)` for the role `draft`.
- `RepoView`: a `Draft models` section after the projectors (`repo.drafts`); the empty state counts the three
  lists; the VRAM fit and the "also download the projector" add-on stay for regular models only.
- `QueueList`: a `draft` badge when `draftTypeOf(item.name)` is not null, next to the `mmproj` one.

- [ ] **Step 1: Write the failing tests**
  - `lib/models.test.ts`, `the draft picker lists the detected drafts first, then the models (#174)` and `a detected
    draft is not offered as a model (#174)` on `pickerItems`; `the Drafts tab lists the detected drafts only (#174)`
    on `inTab` (a regular model under `model` and `all`, a draft under `draft` and `all`, a projector under `mmproj`
    and `all`, an unreadable file under the four).
  - `specType.test.ts`, `a type is added at the end and removed where it is (#174)`: `('', 'draft-mtp')` →
    `'draft-mtp'`; `('draft-mtp', 'ngram-mod')` → `'draft-mtp,ngram-mod'`; `('draft-mtp,ngram-mod', 'draft-mtp')` →
    `'ngram-mod'`; `(' draft-mtp , ngram-mod ', 'ngram-mod')` → `'draft-mtp'`.
  - `profiles/draft.test.ts`, `a change of draft model or spec type changes the command (#174)` on `commandChanged`.
- [ ] **Step 2: Run** — `pnpm exec vitest run app/src/lib/models.test.ts app/src/components/args
      app/src/features/profiles` → the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — the same command → green; `pnpm --filter ./app exec tsc` → no error; `pnpm lint` → exit 0.
- [ ] **Step 5: Commit** — `feat: Draft model on profiles, the models list and the download drawer (#174)`.

---

### Task 8: Benchmark and Tuning (web)

**Files:**

- Modify: `app/src/lib/bench.ts`, `bench.test.ts`, `app/src/features/bench/BenchForm.tsx`, `app/src/lib/tuning.ts`,
  `tuning.test.ts`, `app/src/features/tuning/ModelCard.tsx`, `actions.ts`

**Interfaces:**

- Consumes: `SpecTypeField`, `ModelPicker` (Task 7), `specTypeIssue`, `specTypeFor`.
- Produces:
  - `lib/bench.ts`: the form gains `draftPath: string` and `specType: string` (empty by default); `formFromSpec` reads
    them, `specFromForm` writes `trim() || null`.
  - `BenchForm`: `Draft model (optional)` (picker `draft`) and `Speculative decoding (optional)` after the projector;
    in llama-bench mode both carry the projector's hint, `Ignored by llama-bench, kept for “Create profile” and
    “Rerun”.` Picking a draft fills an empty spec type.
  - `lib/tuning.ts`: state `draftPath: string | null` and `specType: string | null`; `setDraft(path: string | null,
    draftType?: DraftType | null)` (resets the estimate and the plan like `setModel`, fills an empty spec type);
    `TextField` gains `'specType'` (`fromText` gives `{ specType: text.trim() || null }` unless `specTypeIssue`
    reports), so an invalid text keeps the last valid value and disables "Run sweep" as the three other fields do;
    the estimate's payload and `sweepSpecOf` carry both; `fromProfile(id)` takes them from the draft of the run,
    `fromProfile(null)` clears them.
  - `ModelCard`: the two fields after the projector, the spec type bound to `texts.specType` and `setText`.
  - `actions.ts`: `profileFromEstimate` writes `draft` like `mmproj` and copies `specType`; `benchFromEstimate` passes
    `draftPath` and `specType`.

- [ ] **Step 1: Write the failing tests**
  - `lib/bench.test.ts`, `a run carries its draft model and spec type (#174)`: `specFromForm` of a form with both,
    then `formFromSpec` back; empty texts give `null`.
  - `lib/tuning.test.ts`, `a sweep and its estimate carry the draft model (#174)`: `sweepSpecOf` and the payload of
    the estimate call; `picking a draft fills an empty spec type (#174)` (`setDraft(path, 'mtp')` → `draft-mtp`, a
    typed one is kept); `no sweep is launched while the spec type has an error (#174)`.
- [ ] **Step 2: Run** — `pnpm exec vitest run app/src/lib` → the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — the same command → green; `pnpm --filter ./app exec tsc` → no error; `pnpm lint` → exit 0.
- [ ] **Step 5: Commit** — `feat: Draft model on Benchmark and Tuning (#174)`.

---

### Task 9: the contract, the docs and the check on a running instance

**Files:**

- Modify: `app/server/contract/cases.ts` (only if the coverage test asks for a case), `app/server/contract/golden.json`
  (generated), `site/content/docs/profiles.mdx`, `models.mdx`, `hugging-face.mdx`, `benchmark.mdx`, `tuning.mdx`,
  `sweeps.mdx`, `guides/speculative-decoding.mdx`, `site/content/developers/server/supervisor.mdx`, `database.mdx`,
  `hugging-face.mdx`, `bench.mdx`, `tuning.mdx`, `developers/shared.mdx`, `frontend.mdx`, the page of `llamacpp-js`,
  and `site/src/landing/sections/ProfilesSection.tsx` if it reproduces the fields of the profile form

- [ ] **Step 1: Regenerate the golden** — `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts`,
      then read its diff: only `draftType`, `drafts`, `draftPath`, `specType`, the role and the new 404 may appear.
- [ ] **Step 2: Update the docs.** The guide `speculative-decoding.mdx` now sets a draft through the profile's fields
      (the flags `-md` and `--spec-type` are refused in the arguments), says what the app fills on its own and that a
      draft without a type is left to llama-server (MTP and DFlash only). `database.mdx`: migration 18, the two
      columns, `schema_version` 18. `tuning.mdx` (developers): the draft's size on the first card is an
      approximation. Read the table of "Keep the docs in sync" (`developers/contributing/workflow.mdx`) for the rest.
- [ ] **Step 3: Run everything** — `pnpm lint`, `pnpm check` (`pnpm check 2>&1 | grep -c 'effect('` → 0),
      `pnpm test`, `pnpm site:build`, `pnpm --dir site check-links` → all green.
- [ ] **Step 4: Check on a throwaway instance** (a temporary data directory, the fake binaries of
      `app/server/testdata/fake/`, a port such as 7871, the address `192.168.0.20`; never the everyday instance, no
      GPU): a database with a profile holding `-md` and `--spec-type` in its arguments opens with both in the fields
      and starts with the same command; the Drafts tab and the draft picker list a file named `mtp-…gguf`; a server
      run and a sweep show `-md` and `--spec-type` in their command; "Create profile" from a run keeps both; a spec
      type with a space is refused on the three pages. Stop the instance and delete its directory.
- [ ] **Step 5: Commit** — `docs: Draft models (#174)` (with the golden).
