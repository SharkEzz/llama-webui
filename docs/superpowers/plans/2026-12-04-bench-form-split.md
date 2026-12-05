# Split the Benchmark Form Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline, as for #200 and #201) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

## Context

`repowise next` (2026-12-04, after #201 merged) puts first, for this week, the code-shape findings that recent commits left. It starts with `BenchForm` (`app/src/features/bench/BenchForm.tsx:61–420`):

- cyclomatic complexity 30 (critical);
- 126 lines of logic besides 202 of markup (high);
- 0 % coverage, no test file, a churn hotspot in the top 2 %.

Its coverage is also stale: last ingested at `abdffd2bd`, while the index is at `6af9017b1`.

**Goal:**

- Refresh Repowise's coverage.
- Then break up `BenchForm` without changing what the Benchmark page shows or does. Its decisions become pure functions tested in Node, and its JSX becomes section components.

**Architecture:**

- What `BenchForm` decides becomes pure functions in `benchFormLook.ts`, tested in Node like `lib/bench.ts`:
  - the hints that depend on the tool;
  - the list of devices;
  - the error a field shows when its editor already shows one;
  - when Run is disabled;
  - the name in the stop dialog;
  - the patch of a draft pick.
- The field primitives (`FieldMessage`, `TextField`, `PathField`, `OptionField`) move as they are to `BenchFields.tsx`.
- The sections of the form become components in `BenchFormSections.tsx`: `SourceFields`, `ModelFields`, `RunFlags`, `DeviceFields`, `ExtraFlags`, `IgnoredAlert`, `StopServerDialog`.
- `BenchForm` reads the store, then wires the sections.

**Tech Stack:** React 19 (React Compiler lint rules), Zustand stores, Tailwind 4, shadcn, Vitest in Node without a DOM.

**Spec:** none: this is a refactor. The behaviour to keep is the current `BenchForm.tsx` (master `6af9017b1`).

## Global Constraints

- **Same output:** the same ids (`bench-<field>`, `dev-<id>`, `bench-tsAll`), labels, `aria-*`, classes, placeholders and texts, in the same order. The same disabled states, and the same calls to the store (`setForm` patches, `fromProfile`, `launch`, `loadDevices`, `reloadProfiles`).
- **Tests:**
  - No new dependency. Tests are `*.test.ts` in the `web` Vitest project (Node, no DOM).
  - `benchFormLook.ts` imports neither React nor a component. It may import `splitArgs` and types from `@/lib/bench`, which `lib/bench.test.ts` already loads in Node, and plain values from `@llama-webui/shared`.
  - Like the topology tests, `benchFormLook.test.ts` runs no Effect.
- **React rules** of `conventions.mdx` › React:
  - no `react-hooks/…` directive;
  - every section reads what it shows from props, except `BenchForm`, which keeps the store selectors and the effect that loads profiles and devices;
  - a section never reads the whole store (`zustand-no-whole-store-destructure`).
- **No sort rules:** keep the order of props and keys as they are (memory `no-sort-rules`).
- **Commits:**
  - English comments; commits in English, each with `pnpm lint`, `pnpm check` and the `web` tests green.
  - The final branch gets the full `pnpm test`.
- **Package updates:** the user's uncommitted updates on `master` (`app/package.json`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`: pnpm 12.26.0, `@effect/tsgo`, `lucide-react`, `shadcn`, `@tanstack/react-virtual`) go in their own first commit on the branch (`chore: Update dependencies`), at the user's request. `pnpm install --frozen-lockfile` passes with them.
- **Docs:** nothing visible changes. The page's user doc (`/docs/benchmark/`) and its screenshots stay as they are. `frontend.mdx` has no `bench/` file table, so there is no developer doc to update. Check the mapping table of `site/content/developers/contributing/workflow.mdx` before the PR.
- **Ports:** never 7860, which is the everyday instance and profiling. Browser checks use 7861 on `192.168.0.20`, never localhost.

## Review Focus

1. **The devices list:**
   - A `-dev` from a profile or a rerun that `--list-devices` lacks stays listed, checked, labeled `missing from --list-devices`, with no badge.
   - Devices with `totalMib === 0` are hidden.
   - The badge comes from `deviceRole` over all devices, not only the shown ones.
   - Tested in Task 1 (`shownDevices`).
2. **The double error:**
   - A field whose `ArgsEditor` already shows a problem (it does not parse, or a flag is refused) does not repeat the store's error under it.
   - The env error shows only when `parseEnv` finds no error itself.
   - Tested in Task 1 (`argsFieldError`, `envFieldError`).
3. **Run is disabled** while a run is live, while launching, with an external server, or with a blank model path (`trim()`). Tested in Task 1 (`runDisabled`).
4. **The stop dialog:**
   - `launch()` answering `'confirm'` opens it, naming the running profile, or `the active profile` when the state has none.
   - "Stop and run" closes it and calls `launch(true)`.
   - The name is tested in Task 1 (`confirmName`); the flow is a browser check in Task 4 if a profile can run, otherwise a ledgered ruling.
5. **The draft pick** fills an empty (after `trim()`) spec type with `specTypeFor(draftType)` and never overwrites one already typed. Tested in Task 1 (`draftPatch`).
6. **The tool switch** changes the hints of six places together:
   - the tool description;
   - the projector, the draft and the spec type (only for llama-bench);
   - the server flags;
   - the llama-bench flags.
   - The "will not reproduce the whole profile" alert shows only for llama-bench with ignored flags.
   - Tested in Task 1 (`KIND_HINTS`); a browser check in Task 4.

---

### Task 0: Refresh Repowise's coverage, then the baseline

- [ ] **Step 1: Coverage.** Take the `coverage` artifact of the CI run of `master` at `6af9017b1`. It matches the committed tree exactly, unlike a local run with the uncommitted dependency changes.
  ```bash
  gh run list --branch master --workflow ci.yml --limit 5 --json databaseId,headSha,conclusion
  gh run download <id of the run with headSha 6af9017b1…> -n coverage -D <scratchpad>/coverage-6af9017
  repowise coverage add <scratchpad>/coverage-6af9017/lcov.info
  ```
  If that run has no `coverage` artifact, or it failed: run `pnpm test:coverage > <scratchpad>/cov.log 2>&1` at the root, then `repowise coverage add coverage/lcov.info`.
  Expected: `get_health(targets=["app/src/features/bench/BenchForm.tsx"], include=["coverage"])` shows `freshness.status` other than `stale` and `ingested_commit_sha` `6af9017b1…`.
- [ ] **Step 2: Branch.** `git switch -c refactor/bench-form`. Commit the package updates alone (`chore: Update dependencies`), then copy this plan to `docs/superpowers/plans/2026-12-04-bench-form-split.md` and commit it alone (`docs: Add the plan for splitting the benchmark form`).
- [ ] **Step 3: Baseline.**
  - Build `master` (`pnpm build`) and start it apart: `node app/.output/llama-webui.mjs --host 0.0.0.0 --port 7861 --data-dir <scratchpad>/bench-baseline`.
  - In Chrome, open `http://192.168.0.20:7861/bench`.
  - Save a DOM dump of the form card with `read_page` or `javascript_tool` (`document.querySelector('form').outerHTML`) for both tools, llama-bench and Server.
  - Take a screenshot of each, dark theme.
  - Keep them in the scratchpad for Task 4, then stop the instance. The `pkill -f` pattern must not match the shell running it: use the PID from `ss -ltnp 'sport = :7861'`.

### Task 1: The decisions of the form, pure (`benchFormLook.ts`)

**Files:**

- Create: `app/src/features/bench/benchFormLook.ts`
- Create: `app/src/features/bench/benchFormLook.test.ts`
- Modify: `app/src/features/bench/BenchForm.tsx`. The functions replace:
  - lines 51–55 (`editorShowsProblem`) and 78–93;
  - lines 95–101 (the confirm name);
  - lines 154–156, 172, 180, 183–185, 195, 252, 326–331, 348–353, 366, 369 and 390.

**Interfaces:** `benchFormLook.ts` exports:

- `editorShowsProblem(text: string, issue: (arg: string) => Option.Option<string>): boolean`, moved as is.
- `argsFieldError(text, issue, error: string | undefined): string | undefined`: `undefined` when `editorShowsProblem`, else `error`.
- `envFieldError(env: string, error: string | undefined): string | undefined`: `error` only when `parseEnv(env)` has no `error`. `parseEnv` comes from `@/components/args/argsText`; check that it loads without a DOM, and if it does not, keep this one in the component and ledger it.
- `ignoredFlags(serverArgs: string): Array<{ flag: string; why: string }>`: `ignoredByBench(split)`, or `[]` when the text does not split (`splitArgs`).
- `ShownDevice = { id: string; label: string; badge: string | null }`.
- `shownDevices(devices: readonly BenchDevice[] | null, dev: readonly string[]): ShownDevice[]`: lines 83–93.
- `toggleDevice(dev: readonly string[], id: string, on: boolean): string[]`: line 252, appended in the order checked.
- `runDisabled(s: { live: unknown; launching: boolean; external: boolean; modelPath: string }): boolean`: line 390.
- `confirmName(state: ServerState | undefined): string`: line 99.
- `draftPatch(path: string, draftType: DraftType | null, specType: string): Partial<BenchForm>`: lines 183–185.
- `IGNORED_BY_BENCH`, moved, and `KIND_HINTS: Record<BenchForm['kind'], { tool: string; ignored: string | undefined; serverArgs: string; benchArgs: string }>`, holding today's four texts per tool, word for word.
- `splitArgs` is imported from `@/lib/bench`: `lib/bench.test.ts` imports that module at its top level in Node.

Steps:

- [ ] **Step 1: Write `benchFormLook.test.ts` first**, with the values of today's component. Run it.
  - Expected: FAIL, because the module does not exist.
  - The cases:
    - `shownDevices`:
      - `null` → `[]`;
      - a GPU with `totalMib` 24576 → label `"<name> · 24.0 GiB"` (via `fmt`) and badge `null` (`gpu`);
      - an integrated device → badge `'iGPU'`;
      - `totalMib` 0 → hidden;
      - a `dev` id absent from the devices → `{ label: 'missing from --list-devices', badge: null }`, after the GPUs.
    - `toggleDevice`: appends at the end, removes only the given id.
    - `argsFieldError`:
      - unparsable text (an open quote) → `undefined`;
      - a refused flag (`serverArgIssue` on a reserved flag such as `--port`) → `undefined`;
      - valid text → the error.
    - `envFieldError`: `'NOPE'` → `undefined`; `'A=1'` → the error.
    - `ignoredFlags`: `'-c 40000 --jinja'` → `[{ flag: '-c', … }]`; an open quote → `[]`.
    - `runDisabled`: each of the four conditions alone disables it; a model path of `'  '` is blank; everything clear → `false`.
    - `confirmName`: a managed state with a profile → its name; `undefined` or a state with no profile → `'the active profile'`.
    - `draftPatch`:
      - a blank spec type gets `specTypeFor(draftType)`;
      - a typed one is kept (only `draftPath`);
      - `draftType` `null` → `specTypeFor(null)`.
    - `KIND_HINTS`: the llama-bench and server texts of the four places, word for word, and `ignored` undefined for `server`.
- [ ] **Step 2:** Write `benchFormLook.ts` by moving the code, then use it in `BenchForm.tsx`.
  - Run `pnpm exec vitest run --project web app/src/features/bench`.
  - Expected: PASS.
- [ ] **Step 3:** `pnpm check` and `pnpm exec oxlint -c app/src/oxlint.config.ts --deny-warnings app/src/features/bench`, then `pnpm lint`.
  - Expected: 0 error, no `effect(` line.
- [ ] **Step 4: Commit:** `refactor: The decisions of the benchmark form as pure functions`.

### Task 2: The field primitives (`BenchFields.tsx`)

**Files:**

- Create: `app/src/features/bench/BenchFields.tsx` (moved: `FieldMessage`, `TextFieldProps`, `TextField`, `PathField`, `OptionField`, `DEFAULT`)
- Modify: `app/src/features/bench/BenchForm.tsx` (removes lines 422–523, except `IGNORED_BY_BENCH`, which went to `benchFormLook.ts` in Task 1)

Steps:

- [ ] **Step 1:** Move the code as is and export the five names.
  - Add `fieldProps(form, errors, setForm, k: TextKey)`, the `field` helper of lines 103–108 with `TextKey` (line 58), as an exported function of `BenchFields.tsx`.
  - Note: `fieldProps` returns a new `onChange` at each render, as today.
- [ ] **Step 2:** `pnpm check`, `pnpm lint`, `pnpm exec vitest run --project web app/src/features/bench`.
  - Expected: green.
- [ ] **Step 3: Commit:** `refactor: The fields of the benchmark form in their own file`.

### Task 3: The sections (`BenchFormSections.tsx`) and a thin `BenchForm`

**Files:**

- Create: `app/src/features/bench/BenchFormSections.tsx`
- Modify: `app/src/features/bench/BenchForm.tsx`

**Interfaces:** each section receives `form: BenchForm`, `errors: Partial<Record<FormField, string>>`, `setForm: (patch: Partial<BenchForm>) => void`, plus:

- `SourceFields({ form, profiles, onProfile, setForm })`: the profile `Select` and the Tool `Tabs` (lines 124–159). `NO_PROFILE` moves here.
- `ModelFields({ form, errors, setForm })`: the three `PathField`s and the spec type (lines 161–196).
- `RunFlags({ form, errors, setForm })`: the `-ngl` … `-ctv` grid (198–232), the `-ot` textarea (297–306) and `-p -n -r` (308–312). They stay as three blocks in the same order in the DOM. If keeping that order needs two components, `RunFlags` and `LoadFlags`, split it so and ledger it.
- `DeviceFields({ form, errors, setForm, devices })`: the fieldset (234–295), with `shownDevices` and `toggleDevice`.
- `ExtraFlags({ form, errors, setForm })`: server flags, llama-bench flags and env (314–367).
- `IgnoredAlert({ ignored })`: lines 369–384. `BenchForm` renders it only when `form.kind === 'bench' && ignored.length > 0`.
- `StopServerDialog({ name, onCancel, onConfirm })`: lines 396–417. `open` is `name !== null`.

**Rule:** the DOM order and the wrappers (`grid`, `flex`, `fieldset`) stay exactly as they are. A section returns a fragment when it covers several top-level blocks of the form.

Steps:

- [ ] **Step 1:** Move each section; `BenchForm` keeps:
  - the store selectors;
  - the effect;
  - `external`, `ignored` (`useMemo` over `ignoredFlags`) and `confirm`;
  - `launch`;
  - the `<form>`, the Run row and the dialog.
- [ ] **Step 2:** `pnpm check`, `pnpm lint`, `pnpm exec vitest run --project web app/src/features/bench`.
  - Expected: green.
- [ ] **Step 3:** `repowise update`, then `get_health(targets=["app/src/features/bench/BenchForm.tsx", "app/src/features/bench/BenchFormSections.tsx", "app/src/features/bench/BenchFields.tsx"], include=["biomarkers"])`.
  - Expected: no `complex_method` or `large_method` left on `BenchForm`, and no new critical finding in the new files.
  - If one remains, split the section it names before committing.
- [ ] **Step 4: Commit:** `refactor: Split the benchmark form into sections`.

### Task 4: Same page, checked in the browser, then the PR

- [ ] **Step 1:** Build the branch and start it as in Task 0, on port 7861 with a new data directory. Open `http://192.168.0.20:7861/bench`.
- [ ] **Step 2:** Compare the DOM dumps with Task 0, for both tools. Expected: identical, apart from React's generated ids (`useId`, Radix). Compare the screenshots.
- [ ] **Step 3:** Check the behaviour:
  - Switch the tool: the six hints and the alert change together. With `-c 4096` in the server flags, the alert lists `-c` under llama-bench only.
  - An open quote in the server flags: the editor's error shows, and the one under the field does not after a Run.
  - Check and uncheck devices: `-ts` per device appears and disappears, and the general `-ts` shows only with nothing checked. If the instance reads no device, check the "No devices read" text and ledger it.
  - Run stays disabled with a blank model.
  - Picking a draft fills an empty spec type, and a typed one is kept.
  - The stop dialog: only if a managed profile can run on 7861 without the GPUs of the everyday instance. Otherwise ledger a ruling: the name is tested, and the JSX moved as is.
- [ ] **Step 4:** Full `pnpm test`, plus `pnpm lint` and `pnpm check`. Expected: green.
  - Use `repowise distill pnpm test` or a log in the scratchpad.
- [ ] **Step 5:** Final review with a fresh reviewer (executing-plans › Final Review), with the Review Focus above.
- [ ] **Step 6:** Stop the instance and delete its data directory.
  - Push `refactor/bench-form`.
  - Open the PR `refactor: Split the benchmark form`, whose description mentions the dependency commit. Do not merge it.

## Verification (end to end)

- **Unit tests:** `pnpm exec vitest run --project web app/src/features/bench` covers the pure decisions (`benchFormLook.test.ts`).
- **Same page:** the DOM dumps before and after, plus the checks of Task 4 Step 3 on `192.168.0.20:7861`.
- **Repowise:** `get_health` on `BenchForm.tsx` shows neither `complex_method` nor `large_method`. Coverage is refreshed (Task 0) and, after the merge, the CI `coverage` artifact adds the new test.
- **Suites:** `pnpm lint`, `pnpm check` and `pnpm test` are green before the PR.
