# Bench and Tuning flags, draft models, custom and shared tuning presets (#175, #174, #176)

Four lots, one pull request each, in this order: each builds on the one before.

| Lot | Issue | What it delivers                                                                 |
| --- | ----- | -------------------------------------------------------------------------------- |
| L1  | #175  | Free flags and environment variables on the Benchmark and Tuning pages           |
| L2  | #174  | A draft model field (`-md`) on profiles, Benchmark and Tuning                    |
| L3  | #176  | The preset language (new package `@llama-webui/presets`) and custom presets      |
| L4  | #176  | Community sharing: the `llama-webui-presets` repository and its dialog in the UI |

Each lot gets its detailed plan in `docs/superpowers/plans/` before its work starts.

## Where things stand

- **Benchmark** has one free field, "Other server flags" (`BenchForm.tsx:277-293`), that llama-bench ignores. **Tuning**
  shows the source profile's leftover flags read-only (`ModelCard.tsx:122-142`). Neither page has environment
  variables: they come from the settings and the source profile.
- **A draft model** is only a free argument (`-md`) today. Nothing recognises it in the model list or the download
  drawer, and `-md` is not reserved.
- **A tuning preset is an objective, not a set of flags**: target context, minimum context, preferred KV cache type,
  `-ub` and a score function (`packages/webui-shared/src/tuning.ts:27-78`). The five presets are code behind a closed
  id list; the estimator keys behaviour on `big` (`app/server/tuning/estimate.ts:100,130-137,387`) and the client on
  `agent` (`app/src/lib/tuning.ts:144`). A sweep stores only its preset's id and the ranking is recomputed from it on
  every read (`RankingTable.tsx:59-63`).
- **Nothing exists for scripting or sharing**: no sandbox, no GitHub call, no OAuth, no token storage. The server only
  talks to llama-server, Hugging Face and the OTLP endpoint.

## Decisions (2026-11-30)

- **What a preset holds**: the objective, pinned parameters, extra llama-server flags, environment variables, a
  proposed sweep search space and a score formula. The estimator keeps computing what fits in memory.
- **Language**: a home-made mini-language, no third-party language dependency. Declarative and total: `let`,
  `if/then/else`, arithmetic, comparisons, list operations (`where`, `map`, `sort`, `count`, `sum`, `min`, `max`) and
  the helpers it provides. No loop, no author-defined function, no recursion, no I/O. Types are checked before any
  evaluation.
- **Package**: the language lives in a new private package, `packages/webui-presets/` (`@llama-webui/presets`), not in
  `webui-shared`. It is written with Effect.
- **No web requests** from a preset.
- **Editor**: one code editor with a live "On this machine" panel. A custom preset starts as the copy of a shipped one.
- **Sharing**: a dedicated GitHub repository, `llama-webui-presets`, one file per preset, changed by pull requests. A
  green pull request that only touches its author's folder merges by itself. The app reads an index published on that
  repository's GitHub Pages and publishes through a prefilled github.com "new file" URL: no OAuth, no token in the app.
- **What a community preset may emit**: the structured tuning parameters, a closed list of llama-server flags, and
  environment variables allowed **name by name**. Every `LLAMA_ARG_*` variable is refused: almost every llama-server
  flag has one, which would bypass the flag list. A preset the user wrote in the editor is as free as a profile.
- **Every import is "from elsewhere"**: a preset imported from a file goes through the same allow-list and the same
  review step as one from the community repository. A file outside the allow-list is refused, with the flags and
  variables that refuse it; nothing is imported as trusted because it came as a file.
- **#175**: environment variables apply to both tools; llama-server flags go to server runs, sweep validation and the
  created profile; a new free "llama-bench flags" field goes to llama-bench runs, hence to a sweep's exploration.
- **#174**: a general "Draft model" field, not an MTP-only one, with the speculation type next to it.

Calls made while designing, open to correction:

- The "dynamic" badge is computed: a preset has it as soon as it reads the hardware, the model or the software.
- An imported preset is a local copy pinned at a revision. An upstream change shows as a diff to accept.
- The resolved preset is stored with each sweep: editing or deleting a preset never changes an old ranking.
- Flag names and variable names are literals in the language, so what a preset can emit is known without running it.
- The five shipped presets are rewritten in the language and serve as its examples.

## L1: flags and environment variables (#175)

- **Schemas** (`packages/webui-shared/src/bench.ts`, `sweep.ts`): `benchSpecBase` gains `env` and `benchArgs`. `env`
  takes the name filter of `settings.ts:18-24`, exported and also applied to `ProfileInput.env` (checked only by the
  client today). `benchArgs` refuses a flag a field covers and the ones the app sets (`-m -o -r -p -n --progress`).
  Stored specs default to `{}` and `[]`.
- **Precedence**: environment `settings < source profile < run`; a user flag wins over a preset's flag of the same
  name. New `packages/webui-shared/src/args.ts`: `mergeFlags`, which generalises `mergeArgs`
  (`app/src/features/tuning/actions.ts:19-34`) with the aliases of the flag catalog. A flag covered by a structured
  field stays refused (`serverArgsField`, `bench.ts:148-165`).
- **Server**: `app/server/bench/execute.ts:65-112,262-263` (environment of both branches, `benchArgs` appended to the
  llama-bench command), `BenchRunner.ts:634-650` (validation runs), `toProfile.ts` (carried to the created profile).
- **UI**: `ArgsEditor` moves to `app/src/components/`; `EnvEditor.tsx` is extracted from `ProfileForm.tsx:172-189`;
  `BenchForm.tsx` gets both flag fields and the variables; `ModelCard.tsx` gets editable flags and the variables.
- **Tests**: `bench.test.ts`, `execute.test.ts`, `BenchRunner.test.ts`; the contract golden regenerated.
- **Docs**: `docs/benchmark.mdx`, `tuning.mdx`, `sweeps.mdx`, `developers/server/bench.mdx`, `developers/shared.mdx`.

## L2: draft models (#174)

- **Detection** follows llama.cpp (`common/download.cpp:696-702`): `mtp-`, `dflash-`, `eagle3-`, `dspark-`, read on
  the file's base name, at its start or after a separator, whatever the case (llama.cpp searches the whole path: a
  folder name would turn every file under it into a draft). The header cannot tell a head from a full model (checked
  on two real `mtp-` files: same `general.type`, architecture, `block_count` and `nextn_predict_layers` as the model
  next to them). The table goes in `packages/llamacpp-js`. `ModelSummary.draftType` is null for a regular model, which
  stays pickable as a draft (`draft-simple`); a detected draft leaves the Models tab and the model picker. No purge of
  `model_cache`: a summary without `draftType` no longer decodes, so it is read again.
- **Profile**: `draft` and `specType` (a comma-separated list of names, whatever the build lists). `RESERVED_FLAGS`
  gains `-md`, `--model-draft`, `--spec-draft-model` and `--spec-type`; `app/server/supervisor/command.ts:86-94` emits
  `-md` and `--spec-type`. The types offered come from the `--help` catalog. Picking a draft fills an empty type
  (`draft-<type>`, `draft-simple` for a regular model). A profile file with `-md` in its arguments is refused at
  import like any reserved flag: only the migration moves stored flags.
- **Migration `0018_profiles_draft`**: two columns, then the last draft flag (space and `=` forms) and every
  `--spec-type` move out of `args_json`.
- **The mmproj plumbing to mirror**: `allowedPath.ts`, `usage.ts` (role `draft`), `hf/variants.ts` (a `drafts` list),
  `tuning/models.ts` (`draftBytes` in the estimate), `benchSpecBase.draftPath` and `benchSpecBase.specType` (the
  flag is reserved, so a server run needs the field).
- **UI**: `ProfileForm.tsx` (field and type), `ModelPicker.tsx`, `ModelsPage.tsx` (a Drafts tab), `RepoView.tsx` (a
  "Draft models" section), `BenchForm.tsx`, `ModelCard.tsx`.
- **Tests**: the migration (a profile with `-md` in its arguments), `variants`, `command`, the golden.
- **Docs**: `profiles`, `models`, `hugging-face`, `benchmark`, `tuning`, `guides/speculative-decoding`,
  `developers/server/{supervisor,database,hugging-face}`.

## L3: the preset language and custom presets (#176)

L3 ships in two pull requests (decided 2026-12-01). **L3a** is a basic but solid base: the package, a small language
that covers what the five shipped presets need (`preset`, `description`, `let`, the objective, `sweep`, `score`, `if`,
arithmetic, a few builtins), those presets written in it, and the estimator, the search space and the ranking running
through it with results strictly equal to before; nothing changes on screen
(`docs/superpowers/plans/2026-12-01-l3a-preset-language.md`, whose last section lists what it leaves out). **L3b**
completes the language described below (`pin`, `flag`, `env`, list operations, unknown values, the PCIe fields, the
memory helpers, `software`) and adds custom presets (the table, `PresetsApi`, the picker and the editor, file import
and export with the allow-list, the user guide). L3b is one pull request, stacked on L3a's, written as two plans: the
language (`docs/superpowers/plans/2026-12-01-l3b-1-preset-language.md`), then custom presets
(`docs/superpowers/plans/2026-12-01-l3b-2-custom-presets.md`).

Decided on 2026-12-01 for L3b: the score reads the machine and the model, frozen when the sweep is created, and the
run's VRAM peak and draft acceptance; a `let` is evaluated when it is read; the editor of a custom preset is a large
panel over the Tuning page (the code on the left, "On this machine" on the right, Cancel and Save), which reuses the
model and the hardware the page has selected.

### The package `@llama-webui/presets`

`packages/webui-presets/`, private, written with Effect, run by the browser and by the server.

- **Dependencies**: `effect` (`catalog:`) and `@llama-webui/shared` (`workspace:*`). The direction is one way:
  `webui-shared` never imports it (`no-restricted-imports` in `packages/webui-shared/oxlint.config.ts`).
- **What stays in `webui-shared`**, because the API definition lives there: the data schemas of the domain
  (`src/presets.ts`: the stored preset, a diagnostic, `PresetEvaluation`, the sweep's snapshot) and the group
  `src/api/PresetsApi.ts`. `rankRuns` and `scoreOf` (`sweep.ts:221-264`) take the score as a function, which the caller
  compiles from the snapshot with the package. The pure memory helpers the language exposes move from
  `app/server/tuning/memory.ts` to `webui-shared`.
- **Setup of a new package**: `tsconfig.json` extending `tsconfig.effect.json`, a `typecheck` script, `typescript`
  from the catalog; `oxlint.config.ts` extending `base` and the test rules, refusing `app/` and, outside its tests and
  its command line, `node:*`; a `presets` Vitest project in `vitest.config.ts`; its entry in the `AFFECTED` table of
  `scripts/profiling/affected.ts`; the "Packages" section of `CLAUDE.md`, the lint table of `conventions.mdx` and a row
  in `workflow.mdx`.
- **Modules** (`src/`): `lexer`, `parser` (recovers line by line), `checker` (returns what the preset reads and
  emits), `eval`, `builtins`, `diagnostics` (line and column), `format`, `context` (one Schema that also gives the
  checker its type environment), `resolve`, `builtin-presets`, `legacy` (the frozen values old sweeps rank by),
  `allowlist` (L3: the file import needs it) and `cli` (L4). The Effect APIs are chosen in the lot's plan, after reading
  `app/node_modules/effect/CLAUDE.md`.

### The language

```
preset "Coding agent"
description "Long prompts on multi-GPU"

let big  = gpus where totalMib >= 16000
let vram = sum(gpus map freeMib)

ctxTarget   = if vram > 40000 then 131072 else 32768
kvPreferred = if count(big) == count(gpus) then f16 else q8_0
pin sm      = if count(big) > 1 then tensor else layer
flag "--jinja"
env "GGML_CUDA_P2P" = 1
sweep ncmoe = around(estimate.ncmoe, 4, 8)

score = 0.7 * pp + 0.3 * tg
```

- **Statements**: `preset`, `description`, `let`, the objective (`ctxTarget`, `ctxMin`, `kvPreferred`, `ub`,
  `placement`, `ramOverflow`), `pin`, `flag`, `env`, `sweep`, `score`. `pin`, `flag`, `env` and `sweep` take an
  optional guard at the end of the line (`pin sm = tensor when count(gpus) > 1`): false, the statement sets nothing.
  A flag's and a variable's name is a literal string, its value a number or a string; `flag "--jinja"` alone emits
  the flag without a value. A flag's value is an argument of its own, held to the rules of a flag's name: it cannot
  be a flag a preset cannot set (`flag "--jinja" = "--model"` is refused). `placement = wide` and `ramOverflow = allow`
  replace what the estimator keys on `big`; `sweep ub = [512, 2048]` what the client keys on `agent`;
  `ctxTarget = unlimited` replaces `Infinity`.
- **Types**: number, boolean, string, symbol (a bare word checked against the target's literals: `f16`, `tensor`),
  list, and the closed records of the context.
- **Staged evaluation**, enforced by the checker, breaks the cycle objective → estimator → search space:

| Stage | Reads                                 | Statements             |
| ----- | ------------------------------------- | ---------------------- |
| 1     | `devices gpus cpu ram model software` | the objective, `pin`   |
| 2     | stage 1 and `estimate`                | `flag`, `env`, `sweep` |
| 3     | stage 1 and the run                   | `score`                |

- **The score does not read `estimate`**: a sweep's request does not carry the estimate, and the snapshot is taken
  when the sweep is created. It reads the run (`pp`, `tg`, `ctx`, and `vramPeakMib` and `draftAcceptPct`, each unknown
  on some runs) and stage 1. The snapshot's score still reads the run only: it is the `score` expression with its
  `let`s written out and every part that reads the machine or the model replaced by its value when the sweep is
  created. Such a part must come down to a number, a boolean, a string, a symbol or a list of those.
- **List operations**: `LIST where BODY`, `LIST map BODY`, `LIST sort by BODY`. In the body, `it` is the item, and
  the fields of an item that is a record are read by their bare name; a field hides a `let` or a root of that name,
  with a warning. From loosest to tightest: `if`; the list operations; `??`; `or`; `and`; `not`; comparisons; `+ -`;
  `* / %`; unary `-`; `.field` and calls.
- **Context**: taken from the existing schemas (`BenchDevice`, `CpuInfo`, the GGUF reader's model with its own field
  names, `Estimate`). A device also carries `role`, `budgetMib` and, from the monitor, `pcieGen`, `pcieWidth` (the link as it runs),
  `pcieGenMax` (its highest generation: an idle card lowers its generation, not its width) and `p2p`
  (true when the driver reports `ok` towards every other card). `software` holds what the app reads today: llama.cpp's
  build and commit, the backends, the flags the binary accepts, llama-webui's version (the root, `has` and
  `versionAtLeast` come with L3b).
- **Unknown values**: a field that may be missing (the PCIe fields of a card the monitor does not read, the build, a
  run's VRAM peak) has an optional type; `x ?? default` and `known(x)` are the only ways to use it, and nothing
  narrows it. `first(list)` is unknown on an empty list; a field read through an unknown record is unknown.
- **Helpers**: `kvBytes`, `computeBytes` (the memory helpers), `around` and `deviceSets` (extracted from
  `suggestedSpace`, `app/src/lib/tuning.ts:126-146`), and `count sum min max first contains any all round floor ceil
  clamp range gib mib has versionAtLeast known`.
- **Totality**: a `let` sees only the names before it, `range` is capped, evaluation has a step budget (100000 per
  resolution and per scored run); a division by zero is a diagnostic, never an exception. A `let` is evaluated when
  it is read: one that fails behind a branch not taken fails nothing.
- **Diagnostics** have a severity. A warning never stops a preset: a `let` nothing reads, `??` or `known` on a value
  that is never unknown, a field that hides a `let`, a field read inside an operation inside another when the outer
  item has it too (an inner operation cannot read the outer item: naming the outer item, `gpus as g where …`, is an
  extension to decide with the owner before L4).
- **What a preset reads and emits** is computed by the checker: the roots it reads, the parameters it pins, the flags
  and variables it emits, the fields it sweeps. A preset is "dynamic" when its objective, a pin, a flag or a variable
  reads the context (a sweep always reads the estimate, so it does not count).

### Data model and API

- `estimate()` takes the resolved objective instead of a `PresetId`. The preset's pins sit under the user's.
- A sweep's request carries the preset's identifier; what is stored is a snapshot, the score included as a source that
  only reads the run. `StoredSweepSpec.preset` is always a snapshot; the old literal is accepted in the database's
  `spec_json` only, where `SweepsRepo` turns it into the frozen snapshot of the `legacy` table. A score that fails on
  a run leaves it unranked.
- **A preset is named by its slug** in every request and in a snapshot. The shipped presets stay code, their five
  slugs reserved; a custom preset's slug comes from its name when it is created and never changes. Its name is the
  `preset "…"` line of its source, unique with case ignored.
- Migration `0019_tuning_presets` (`slug`, `name`, `source`, `origin`, the two dates). Origins: `shipped`, `local`,
  `file`; L4 adds `community` and its `upstream_*` columns with its own migration.
- `PresetsApi` under `/api/tuning/presets`: list, get, create, update, remove, duplicate, export (the source, a
  `.preset` text file), import, `context`, `evaluate`. Errors: `PresetNotFound` 404, `PresetNameTaken` 409,
  `PresetReadOnly` 409, `PresetInvalid` 422 with its diagnostics, `PresetNotAllowed` 422 with the flags and variables
  outside the allow-list. An estimate, a plan and a sweep's creation answer the first, the fourth and the fifth too.
- **Resolution**: one function of the server (`evaluatePreset`) runs every stage and gives a `PresetEvaluation`, each
  part null when it failed (it replaces the `ResolvedPreset` first planned). The estimate's reply carries what the
  preset sets (`emits`: its pins, its flags, its variables).
- **Who wins**: a pin of the user over the preset's; for a flag, the preset's, then the page's other flags, then the
  recommendation's own, the last winning; for a variable, Settings, the source profile, the preset, then the page's.
  The page merges the preset's flags and variables into the sweep's spec, the benchmark and the created profile.
- **The user's choice**: a dialog of the Tuning page lists every flag and variable the preset sets, what the page
  already sets under that name and what runs; the user leaves out what the preset adds or forces what the page
  replaces, name by name, until another preset is selected.
- **Import of a file**: the server checks the allow-list (`allowlist.ts`: a table of rules, each a switch, a bounded
  integer, a bounded number or a closed list of words, so no flag that takes a path, a URL, a host or free text;
  variables by exact name; `LLAMA_ARG_*` refused; the evaluated values checked again at each evaluation). The UI
  shows the source and what the preset sets before the user accepts it. An imported preset stays held to the list
  when it is edited; its duplicate is a local preset, free. The table's first content is settled in the review of
  the lot's plan (`docs/superpowers/plans/2026-12-01-l3b-2-custom-presets.md`, Task 1).
- The client compiles the source on each keystroke (diagnostics, colours, completion, what the preset reads and
  sets); the server resolves it (`evaluate`, shortly after the last change), takes the snapshot and checks every
  save.
- Server: `app/server/presets/{PresetsRepo,Presets,http}.ts`, added to `ApiRoutes`, `Services` and `ServicesTest`.

### UI

`PresetPicker.tsx` (the "dynamic", "imported" and, with L4, "community" badges; Edit or View source, Duplicate,
Export, Delete, Import) and `PresetEditor.tsx` on `CodeTextarea` (highlighting, completion from the builtins and the
context's schema, errors underlined in place and listed under the code, the "On this machine" panel, the list of
what the preset reads, the tree of what it can read here), opened as a large panel over the Tuning page, on the
model and the hardware the page has selected. "Start from the recommendation" uses the resolved search space.

### Tests

- **Parity, committed before the rewrite**: the outputs of `estimate()` and `rankRuns()` frozen for the five presets
  over the fixtures of `estimate.test.ts`, then strict equality once they are written in the language.
- Reference programs (`testdata/*.preset`: diagnostics, reads and emits, result).
- Properties, from a seeded generator: any text never throws; a well-typed program ends within the budget; `format`
  then `parse` is the identity.
- A database with `preset: 'chat'` opens; a sweep's ranking survives the deletion of its preset.

### Docs

`docs/tuning.mdx`, `sweeps.mdx`, a new `docs/guides/presets.mdx` (the language's reference) with its `nav.ts` entry,
`developers/server/tuning.mdx`, `shared.mdx`, `database.mdx`, a page for the package, the Tuning screen of the landing
page (`site/src/landing/`), the Tuning screenshots.

## L4: community sharing (#176)

- **Repository `llama-webui-presets`**: `presets/<login>/<slug>.preset`, `fixtures/{hardware,models}/*.json`,
  `tools/preset-validate.mjs`.
- **Validator**: the package's `cli.ts`, bundled by Rolldown into one file, attached to each llama-webui release with
  its SHA-256. The presets repository carries it at a pinned hash.
- **Its CI**:
  - `validate.yml` (`pull_request`, read-only token, no secret): the base at the root, the pull request under `./pr`.
    Only the base's validator runs; nothing under `./pr` is executed.
  - `automerge.yml` (`workflow_run`, no checkout) checks again through the API that every file is added or modified,
    neither renamed nor a symbolic link, under `presets/<the author's login>/`, then merges with the `sha` pinned.
  - No `pull_request_target`. CODEOWNERS and a required review cover everything outside `presets/`.
  - `publish.yml` writes `index.json` to Pages: `path`, `author`, `name`, `description`, `rev`, `sha256`, `dynamic`,
    `reads`, `flags`, `env`, `source`.
- **Allow-list**: the one L3 wrote for the file import, run by the repository's CI and again by the app at import.
- **App**: `app/server/presets/CommunityHttp.ts` on the model of `HfHttp` (`proxyEnv`, `LLAMA_WEBUI_TEST_OFFLINE`); a
  `CommunityPresets` service (ETag, 10 s, 2 MiB, no redirect, a 10 min cache, 502 `CommunityUnreachable`).
  `CommunityDialog.tsx`: the list, the source, the flags and variables it emits, its evaluation on this machine, edit,
  accept or reject; the diff of an upstream change.
- **Publish**: `https://github.com/<owner>/llama-webui-presets/new/main?filename=presets/<login>/<slug>.preset&value=…`;
  past about 6000 characters the source goes to the clipboard instead.
- **Docs**: a sharing guide, `docs/security.mdx`.
- **The repository**: created by the owner, private while it is built. A private repository has no public index the app
  can read without a token: it goes public when the lot ships, and Pages and the auto-merge settings are turned on
  then, each confirmed with the owner first.

## Non-goals

- A hosted service, accounts or votes.
- Web requests, loops or author-defined functions in a preset.
- A form editor for presets.
- Modelling the memory of a draft model's own placement (`-devd`, `-ngld`).

## Open technical points

- `draftBytes` is counted on the first card: an approximation, to document. The draft's own KV cache and devices
  (`-devd`, `-ngld`) are not modelled.
- The database's `schema_version` becomes 18 with L2's migration, the first since the Nitro server: an earlier version
  still opens the file and ignores the two columns.
- A `LLAMA_ARG_*` variable in a profile's environment already bypasses `RESERVED_FLAGS`: existing behaviour, out of
  scope, to open as an issue.
- A profile imported from a file keeps any flag and any variable, with no review step (`POST /api/profiles/import`):
  the same exposure as a preset file, existing behaviour, out of scope, to open as an issue.
- A non-monotonic score makes the noise band of `rankRuns` negative (`sweep.ts:252-257`): clamp it at zero.
- The PCIe topology fields of the context: `pcieGen`, `pcieWidth` and `p2p` per card, unknown when the monitor does
  not read the card (decided 2026-12-01); `pcieGenMax` added at the review of L3b part 1, the current
  generation of an idle NVIDIA card being 1; no `pcieWidthMax`, NVML's being the card's own width, not the slot's.
- The length limit of GitHub's `value` parameter and the delay of the Pages CDN: measured in L4.

## Verification

Before each pull request: `pnpm lint`, `pnpm check` (no `effect(` line), `pnpm test`; the contract golden regenerated
and its diff read; `pnpm site:build` then `pnpm --dir site check-links`.

End to end, on a running instance:

- **L1**: a llama-bench run with `--numa distribute` and a variable; the stored command and environment show them. A
  sweep applies them to its exploration, and the server flags to its validation.
- **L2**: an existing profile with `-md` is migrated and llama-server starts with `-md` and `--spec-type`; the Drafts
  tab; the drawer's section on a repository with an `mtp-*.gguf`.
- **L3**: duplicate "Agent & RAG", make it dynamic, see the badge and the panel change; the estimate follows; run a
  sweep, delete the preset, the ranking stays.
- **L4**: an index served by `httpStub` in the tests; for real, import a preset, edit it, accept it, then publish.
