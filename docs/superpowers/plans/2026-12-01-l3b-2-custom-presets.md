# L3b, part 2: custom presets — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user duplicates a shipped preset, edits its source in a panel over the Tuning page with a live "On this
machine" view, and tunes with it: its pins shape the estimate, its flags and variables reach the sweep, the benchmark
and the created profile. A preset is exported to a file and imported from one, an imported preset being held to an
allow-list.

**Architecture:** Custom presets are rows of a new table, served with the five shipped ones (still code) by a new
group `PresetsApi`; every request names a preset by its slug. The server resolves a preset in one function
(`evaluatePreset`: objective and pins, the estimate, then flags, variables and search space) that the estimate, the
sweep and the editor's `evaluate` endpoint share. The web app compiles the source on each keystroke for diagnostics,
colours and completion, and asks the server for every value it shows. What a preset emits travels in the estimate's
reply, and the page merges it under what the user typed.

**Tech Stack:** TypeScript on Node ≥ 26.13, Effect (`Schema`, `HttpApi`, `SqlClient`, `Context.Service`, `Result`),
React 19 with Zustand and the shadcn components on Base UI, Vitest with `@effect/vitest`, pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-11-30-tuning-presets-design.md`, section "L3" (updated with the decisions
below).

**Lots:** part 2 of L3b, on the branch `feat/custom-presets`, after part 1
(`docs/superpowers/plans/2026-12-01-l3b-1-preset-language.md`, implemented). Both parts make one pull request,
stacked on `feat/preset-language` (PR #181).

## Global Constraints

- Read `app/node_modules/effect/CLAUDE.md` completely and `docs/superpowers/poc-effect/conventions.md` before writing
  server or shared code, and `site/content/developers/contributing/conventions.mdx` (React, Tailwind) before writing
  web code. The Effect language service is blocking, warnings included: `pnpm check 2>&1 | grep -c 'effect('` gives 0.
- **Parity**: `app/server/tuning/parity.golden.json` is not touched, `UPDATE_PARITY=1` is never used. The five shipped
  presets keep their sources, their slugs (`chat`, `agent`, `context`, `fit`, `big`) and their results.
- **Contract golden**: regenerated with `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts`,
  its diff read: new cases, the new schemas in the OpenAPI document, `emits` in an estimate, and an unknown preset
  answering 404 `PresetNotFound` where a literal refused it. No other reply changes.
- `@llama-webui/presets` stays pure, synchronous, total (any text gives diagnostics, never a throw), on `effect` and
  `@llama-webui/shared` only. `webui-shared` never imports it. No new third-party dependency anywhere.
- `app/src/lib/**` never imports `@llama-webui/presets`: the Dashboard and System pages load the tuning store. The
  package is imported under `app/src/features/tuning/` only.
- A handler never parses a body; a payload decodes strictly; an error an endpoint answers is a `Schema.TaggedError`
  with its status, built with `X.make(…)`, exported from `packages/webui-shared/src/index.ts`. The web tells errors by
  `_tag`, never by text.
- No state copied or reset in an effect (`key`, a derivation in render, `useDraft`); a `setState` after an `await` in
  an effect has its cancel flag; a loading flag is reset in `finally`; an Enter handler guards IME composition.
  `app/src/components/ui/**` is not edited.
- There is no DOM library: what a component decides lives in a plain module beside it, tested there; a render is
  tested by `renderToStaticMarkup` only.
- Every number a shared schema sends is `Schema.Finite` or `Schema.Int`. Numbers and dates shown go through
  `app/src/lib/format.ts`.
- English for the UI, messages, comments, test names and commits. A test that pins this issue's behaviour ends with
  `(#176)`. No sorting of keys, members or attributes beyond oxfmt. Line width 120.
- A test port is never 7860, 7861 or 8080. No test starts a real `llama-server` or touches the GPUs.
- The radio list of the picker keeps a `label` around an `input[type=radio]` per preset, the name in its text:
  `site/scripts/shots.ts` selects "100 GB model" through it.
- Before each commit: `pnpm lint`, `pnpm check`. Before handing the branch back: `pnpm lint`, `pnpm check`,
  `pnpm test`, `pnpm site:build`, `pnpm --dir site check-links`, all green.
- A commit message ends with a `Co-Authored-By:` line naming the model that wrote the commit. Nothing is pushed.

## Decisions this plan adds

Calls of this plan, to correct at its review. The first content of the allow-list (decision 8) is the owner's to
settle.

1. **A preset is named by its slug**, in every request and in a sweep's snapshot. The five shipped slugs are
   reserved. A custom preset's slug is made from its name when it is created (`slugOf`: `Coding agent` gives
   `coding-agent`, a taken slug gets `-2`, `-3`…) and never changes afterwards, a rename included.
2. **A preset's name is the `preset "…"` line of its source**: there is no name field beside the code. Two presets
   cannot have the same name, case ignored, the shipped ones included. A name is at most 80 characters.
3. **Three origins**: `shipped` (code, read-only: its source can be read, duplicated and exported), `local` (written
   here, as free as a profile) and `file` (imported). An imported preset stays held to the allow-list when it is
   edited; **Duplicate** gives a `local` copy, free. The picker shows "imported" (L4 adds "community").
4. **No `upstream_*` column yet**: the table holds what this lot writes. L4 adds its columns with its own migration.
5. **Every value of the "On this machine" panel comes from the server** (`evaluate`, 300 ms after the last change),
   as the Tuning page already does for its estimate. The web app compiles the source on each keystroke (diagnostics,
   colours, completion, what the preset reads and sets) and does not resolve it. `context` gives the panel the tree
   "What a preset reads here", with this machine's values.
6. **An error is underlined where it is and listed under the editor** (line, column, message; a click goes there). A
   message written under its line inside the text would shift the colours off the text they cover.
7. **Who wins**: for a flag, the preset's, then the page's "Other server flags", then the recommendation's own
   (`-c`, `--fit off`…), the last winning. For a variable: Settings, the source profile, the preset, then the page's
   "Environment variables". For a parameter, a pin of the user wins over the preset's. The user overrides this
   order flag by flag and variable by variable (decision 14).
8. **The allow-list's first content** is the table of Task 1: switches, bounded integers, bounded numbers and closed
   word lists. No rule takes free text, so no flag that takes a path, a URL, a host, a template or a key can enter.
9. **Export is the source**, a text file `<slug>.preset` (the format L4's repository holds). Import reads the same.
10. **An imported or duplicated preset whose name is taken** gets ` (copy)`, then ` (copy 2)`…, as a profile does.
11. **`ResolvedPreset` of the design becomes `PresetEvaluation`**: each part is null when it failed, with its
    diagnostics, so the editor shows what resolved beside what did not.
12. **The Tuning screenshots and a screenshot of the editor are taken after the review**, by the main session, once
    the owner frees the demo instance and the GPUs. The guide of Task 9 has no `<Screenshot>` of the editor until then.

13. **The page, not the server, puts a preset's flags and variables into a sweep.** The server resolves them with
    the estimate (and checks an imported preset's values against the allow-list there) and sends them in its reply;
    the page merges them into the sweep's spec, the benchmark and the created profile. They depend on the estimate
    the page shows, the user's pins included, which a sweep's request does not carry: what is shown is what runs. A
    profile and a benchmark are created by the page in any case. The cost: a sweep created straight through the API
    keeps its preset's score and minimum context, not its flags or variables, unless its spec holds them; and the
    creation of a sweep checks no allow-list (its `serverArgs` and `env` are the caller's, as free as today). The
    other way, to choose at the review if preferred: the spec carries the user's pins, the server computes the
    estimate again when the sweep is created, merges and checks there (the estimate may then differ from the one
    shown when the free memory moved in between).

14. **The user chooses, flag by flag and variable by variable, what a preset adds**, in a dialog that lists every
    change the preset makes to the command line and the environment. Each line says what the preset sets, what the
    page already sets under that name, and what runs: **added** (the preset's, nothing of the page's), **replaced by
    yours** (the page's wins, the default), **left out** (the user removed it) or **forced** (the user made the
    preset's win over the page's). An added line can be left out; a replaced one can be forced. The choices are the
    page's state, kept by flag and variable name across new estimates (a dynamic preset that changes a value keeps
    the choice made for its name), and cleared when another preset is selected. A choice for a name the preset no
    longer sets does nothing. A flag or a variable the allow-list refuses to an imported preset cannot be forced: it
    never reaches the page (duplicate the preset to free it). Pins are not in the dialog: a pin of the user already
    replaces the preset's.

## Review Focus

1. **A stored preset the language now refuses, or a preset deleted while it is selected.** The list still answers
   and marks the preset invalid; an estimate with it answers 422 `PresetInvalid` or 404 `PresetNotFound`, never 500;
   the page goes back to `chat` (Task 2 step 1, Task 3 step 1, Task 5 step 1).
2. **A preset that compiles but fails on this machine** (a division by the count of cards on a machine without one,
   a pinned value its field refuses). The estimate and the sweep's creation answer 422 with the diagnostic at its
   line, and no sweep row is written (Task 3 step 1).
3. **An imported preset whose evaluated value leaves the list** (`flag "--threads-batch" = cpu.logicalThreads * 1000`,
   a word with a space in it). Refused when it is evaluated, with the flag and the value; nothing reaches a command
   line (Task 1 step 1, Task 3 step 1).
4. **Names that collide or give no slug**: `Coding Agent` after `coding agent`, `A b` after `a-b`, a name without a
   letter or a digit (`🎯`), a name that is a shipped slug (`chat`), a name of 81 characters, the copy of a copy
   (Task 2 step 1).
5. **A file that is not a preset**: a byte order mark, Windows line ends, a NUL byte, 65537 characters, an empty
   file. The first two import as the same preset; the others are refused with a sentence, before any request
   (Task 8 step 1).

---

### Task 1: The allow-list, a flag with its value, and a source renamed

**Files:**

- Create: `packages/webui-presets/src/allowlist.ts`, `src/allowlist.test.ts`, `src/rename.ts`, `src/rename.test.ts`
- Modify: `packages/webui-presets/src/{ast,parser,resolve,limits,index}.ts`, `src/resolve.test.ts`
- Modify: `packages/webui-shared/src/presets.ts` (`PresetRefusal`, `PRESET_SOURCE_MAX`), `src/index.ts` if needed

**Interfaces:**

- Produces (`packages/webui-shared/src/presets.ts`):

```ts
/** The longest source of a preset, in characters. */
export const PRESET_SOURCE_MAX = 65_536;
/** A flag or a variable an imported preset may not set, or a value it may not give it. */
export const PresetRefusal = Schema.Struct({
  kind: Schema.Literals(['flag', 'env']),
  name: Schema.String,
  message: Schema.String,
}); // identifier 'PresetRefusal', with a description
```

`LIMITS.sourceChars` of the package reads `PRESET_SOURCE_MAX`.

- Produces (`resolve.ts`): `Emits` gains `readonly entries: ReadonlyArray<{ readonly flag: string; readonly value:
  string | null }>`, one per flag emitted, in source order (`flags` stays the same arguments, flattened).
- Produces (`ast.ts`): `PresetStatement` gains `readonly nameSpan: Span` (its string, quotes included).
- Produces (`allowlist.ts`, exported by `index.ts`):

```ts
export type Rule =
  | { readonly type: 'switch' }
  | { readonly type: 'int'; readonly min: number; readonly max: number }
  | { readonly type: 'number'; readonly min: number; readonly max: number }
  | { readonly type: 'word'; readonly words: ReadonlyArray<string> };
/** Each flag an imported preset may set, under every name `llama-server --help` gives it. */
export const ALLOWED_FLAGS: ReadonlyArray<{ readonly names: ReadonlyArray<string>; readonly rule: Rule }>;
/** Each variable an imported preset may set, by its exact name. */
export const ALLOWED_ENV: Readonly<Record<string, Rule>>;
/** What the source alone tells: the flags and the variables outside the list, in source order. */
export const refusedNames: (emits: Compiled['emits']) => ReadonlyArray<PresetRefusal>;
/** What an evaluation tells: the values outside their rule. */
export const refusedValues: (emits: Emits) => ReadonlyArray<PresetRefusal>;
```

- Produces (`rename.ts`, exported): `renamed: (o: { readonly source: string; readonly name: string }) => string` —
  the source with the string of its `preset` statement replaced, every other character kept; a source without that
  statement gets `preset "name"` as a new first line.

**The list** (first content, decision 8):

| Flags (every name)                                                                   | Rule                                               |
| ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `--jinja`, `--no-jinja`                                                              | switch                                             |
| `--swa-full`                                                                         | switch                                             |
| `-kvo`, `--kv-offload`, `-nkvo`, `--no-kv-offload`                                   | switch                                             |
| `--op-offload`, `--no-op-offload`                                                    | switch                                             |
| `--repack`, `-nr`, `--no-repack`                                                     | switch                                             |
| `-kvu`, `--kv-unified`, `-no-kvu`, `--no-kv-unified`                                 | switch                                             |
| `--context-shift`, `--no-context-shift`                                              | switch                                             |
| `--warmup`, `--no-warmup`                                                            | switch                                             |
| `-cb`, `--cont-batching`, `-nocb`, `--no-cont-batching`                              | switch                                             |
| `--cache-prompt`, `--no-cache-prompt`                                                | switch                                             |
| `--cache-idle-slots`, `--no-cache-idle-slots`                                        | switch                                             |
| `--mmproj-offload`, `--no-mmproj-offload`                                            | switch                                             |
| `--mlock`, `--no-mmap`, `--mmap`                                                     | switch                                             |
| `-tb`, `--threads-batch`                                                             | int 1 to 1024                                      |
| `--spec-draft-threads`, `-td`, `--threads-draft`                                     | int 1 to 1024                                      |
| `--spec-draft-threads-batch`, `-tbd`, `--threads-batch-draft`                        | int 1 to 1024                                      |
| `--prio`, `--prio-batch`                                                             | int -1 to 3                                        |
| `--poll`                                                                             | int 0 to 100                                       |
| `--poll-batch`, `--cpu-strict`, `--cpu-strict-batch`                                 | int 0 to 1                                         |
| `-np`, `--parallel`                                                                  | int -1 to 64                                       |
| `--cache-reuse`                                                                      | int 0 to 65536                                     |
| `-cram`, `--cache-ram`                                                               | int -1 to 1048576                                  |
| `-ctxcp`, `--ctx-checkpoints`, `--swa-checkpoints`                                   | int 0 to 1024                                      |
| `--reasoning-budget`                                                                 | int -1 to 1048576                                  |
| `--image-min-tokens`, `--image-max-tokens`                                           | int 1 to 65536                                     |
| `--draft`, `--draft-n`, `--draft-max`, `--spec-draft-n-max`                          | int 0 to 1024                                      |
| `--draft-min`, `--draft-n-min`, `--spec-draft-n-min`                                 | int 0 to 1024                                      |
| `--spec-draft-ngl`, `-ngld`, `--gpu-layers-draft`, `--n-gpu-layers-draft`            | int 0 to 999                                       |
| `--spec-draft-p-min`, `--draft-p-min`                                                | number 0 to 1                                      |
| `--numa`                                                                             | word `distribute`, `isolate`, `numactl`            |
| `-rea`, `--reasoning`                                                                | word `on`, `off`, `auto`                           |
| `--reasoning-format`                                                                 | word `none`, `auto`, `deepseek`, `deepseek-legacy` |
| `--spec-draft-type-k`, `-ctkd`, `--cache-type-k-draft`, and the three names for `-v` | word, the values of `CACHE_TYPES`                  |

| Variables                                                                                                                                                       | Rule       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `GGML_CUDA_P2P`, `GGML_CUDA_ENABLE_UNIFIED_MEMORY`, `GGML_CUDA_NO_PINNED`, `GGML_CUDA_DISABLE_GRAPHS`, `GGML_CUDA_DISABLE_FUSION`, `GGML_VK_PREFER_HOST_MEMORY` | int 0 to 1 |

Left out on purpose: every flag that takes a path, a URL, a host, a port, a key, a template, JSON or free text
(`--alias`, `--chat-template`, `--override-kv`, `--rpc`, `--lora`, `--grammar`, `--tools`, `-hf`…), the sampling
parameters, and what llama-webui or a pin already sets. `--fit` is left out: the recommendation sets it.

**Messages:**

| Case                               | Message                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| A flag outside the list            | `NAME is not a flag an imported preset can set`                                               |
| A variable outside the list        | `NAME is not a variable an imported preset can set`                                           |
| A variable `LLAMA_ARG_…`           | `NAME: an imported preset cannot set a LLAMA_ARG_ variable (each one is a llama-server flag)` |
| A switch with a value              | `NAME takes no value`                                                                         |
| A valued flag without one          | `NAME needs a value`                                                                          |
| An integer or a number out of rule | `NAME: expected an integer from MIN to MAX, got “VALUE”` (`a number` for a number)            |
| A word outside its list            | `NAME: expected <either(words)>, got “VALUE”`                                                 |

- [ ] **Step 1: Write the failing tests**

```ts
// allowlist.test.ts
const names = (body: string) => Arr.map(refusedNames(compile(`preset "x"\n${body}`).emits), (r) => r.message);
const values = (body: string) =>
  Arr.map(
    refusedValues(Result.getOrThrow(resolveEmits({ preset: compile(`preset "x"\n${body}`), context: CONTEXT }))),
    (r) => r.message,
  );
it('an imported preset sets only the flags and the variables of the list (#176)', () => {
  assert.deepStrictEqual(names('flag "--jinja"\nflag "-np" = 2\nenv "GGML_CUDA_P2P" = 1\npin sm = tensor'), []);
  assert.deepStrictEqual(
    names('flag "--alias" = "x"\nflag "--chat-template" = "x"\nenv "LD_PRELOAD" = "x"\nenv "LLAMA_ARG_ALIAS" = "x"'),
    [
      '--alias is not a flag an imported preset can set',
      '--chat-template is not a flag an imported preset can set',
      'LD_PRELOAD is not a variable an imported preset can set',
      'LLAMA_ARG_ALIAS: an imported preset cannot set a LLAMA_ARG_ variable (each one is a llama-server flag)',
    ],
  );
});
it.each([
  ['flag "--threads-batch" = cpu.logicalThreads * 1000', '--threads-batch: expected an integer from 1 to 1024, got “12000”'],
  ['flag "--threads-batch" = 2.5', '--threads-batch: expected an integer from 1 to 1024, got “2.5”'],
  ['flag "--numa" = "numactl now"', '--numa: expected distribute, isolate or numactl, got “numactl now”'],
  ['flag "--draft-p-min" = 1.5', '--draft-p-min: expected a number from 0 to 1, got “1.5”'],
  ['flag "--jinja" = 1', '--jinja takes no value'],
  ['flag "--numa"', '--numa needs a value'],
  ['env "GGML_CUDA_P2P" = 2', 'GGML_CUDA_P2P: expected an integer from 0 to 1, got “2”'],
])('%s is refused when it is evaluated (#176)', (body, message) => assert.deepStrictEqual(values(body), [message]));
it('a value inside its rule passes (#176)', () => {
  assert.deepStrictEqual(values('flag "--threads-batch" = cpu.logicalThreads\nflag "--numa" = "distribute"\nflag "-np" = -1'), []);
});
it('no name of the list is one a preset cannot write, and none is listed twice (#176)', () => {
  const all = Arr.flatMap(ALLOWED_FLAGS, (f) => f.names);
  assert.strictEqual(new Set(all).size, all.length);
  for (const name of all) assert.deepStrictEqual(compile(`preset "x"\nflag "${name}"`).diagnostics, [], name);
  for (const name of Rec.keys(ALLOWED_ENV)) assert.isFalse(name.startsWith('LLAMA_ARG_'), name);
});

// resolve.test.ts
it('a flag comes with its value, one entry per flag (#176)', () => {
  const preset = compile('preset "x"\nflag "--jinja"\nflag "--alias" = "--jinja"\nflag "-np" = 2');
  assert.deepStrictEqual(Result.getOrThrow(resolveEmits({ preset, context: CONTEXT })).entries, [
    { flag: '--jinja', value: null },
    { flag: '--alias', value: '--jinja' },
    { flag: '-np', value: '2' },
  ]);
});

// rename.test.ts
it('a source is renamed in place, every other character kept (#176)', () => {
  assert.strictEqual(renamed({ source: 'preset "A"\nub = 512\n', name: 'A (copy)' }), 'preset "A (copy)"\nub = 512\n');
  assert.strictEqual(renamed({ source: '# mine\npreset   "A" # x\n', name: 'say "hi" \\ bye' }), '# mine\npreset   "say \\"hi\\" \\\\ bye" # x\n');
  assert.strictEqual(renamed({ source: 'ub = 512\n', name: 'B' }), 'preset "B"\nub = 512\n');
});
it('a renamed source compiles to its new name, whatever the name (#176)', () => {
  // 200 names from the seeded generator of `testing/generate.ts` (quotes and backslashes among them)
  for (const name of randomNames(200)) assert.strictEqual(compile(renamed({ source: 'preset "A"\nub = 512', name })).name, name);
});
```

`randomNames(n)` joins `testing/generate.ts`: strings of 1 to 40 characters without a line end or a control character.

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets` — FAIL.
- [ ] **Step 3: Implement.** The value of a flag is checked as the text `resolveEmits` writes (a number by
      `String`). The string writer of `format.ts` (`quoted`) is the one `renamed` uses.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets --project shared` — PASS. `pnpm check` — clean.
- [ ] **Step 5: Commit** `feat: The allow-list of an imported preset, a flag with its value, a source renamed (#176)`

---

### Task 2: Custom presets are stored and served

**Files:**

- Modify: `packages/webui-shared/src/presets.ts` (`Preset`, `PresetInput`, `slugOf`), `src/tuning.ts` (`PresetRef`),
  `src/index.ts`, `src/presets.test.ts` (create)
- Create: `packages/webui-shared/src/api/PresetsApi.ts`; modify `src/api/Api.ts`, `src/api/openapi.test.ts`
- Modify: `app/server/db/migrations.ts` (`0019_tuning_presets`), `app/server/db/Db.test.ts`
- Create: `app/server/presets/PresetsRepo.ts`, `Presets.ts`, `http.ts`, `Presets.test.ts`, `http.test.ts`
- Modify: `app/server/http/attachment.ts` (`textAttachment`), `app/server/http/HttpLive.ts`, `app/server/App.ts`,
  `app/server/testing/services.ts`, `app/server/contract/cases.ts`, `app/server/contract/golden.json`,
  `scripts/profiling/affected.ts`

**Interfaces:**

- Produces (`tuning.ts`): `PresetRef`, a string of at most 64 characters matching `/^[a-z0-9]+(-[a-z0-9]+)*$/`,
  message `unknown preset`, with a description. `PRESET_IDS` and `PresetId` stay (the shipped slugs).
- Produces (`presets.ts`):

```ts
export const PRESET_ORIGINS = ['shipped', 'local', 'file'] as const;
/** A preset as the API gives it: its source and what compiling it tells. */
export const Preset = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
  origin: Schema.Literals(PRESET_ORIGINS),
  dynamic: Schema.Boolean,
  reads: Schema.Array(Schema.String),
  emits: Schema.Struct({ pins: Names, flags: Names, env: Names, sweeps: Names }), // Names = Schema.Array(Schema.String)
  /** Not empty with an error: the stored source no longer compiles, the preset cannot be used until it is fixed. */
  diagnostics: Schema.Array(Diagnostic),
  /** Null for a shipped preset. */
  updatedAt: Schema.NullOr(Schema.Int),
}); // identifier 'Preset'
/** The source of a preset, at most `PRESET_SOURCE_MAX` characters (`a preset is at most 65536 characters`). */
export const PresetInput = Schema.Struct({ source: … }); // identifier 'PresetInput', messageUnexpectedKey 'unknown key'
/** `Coding agent` → `coding-agent`: accents dropped (NFKD without its combining marks), lower case, each run of other characters a `-`, cut at 48 characters, no `-` at either end, `preset` when nothing is left. */
export const slugOf: (name: string) => string;
```

- Produces (`api/PresetsApi.ts`), group `presets`, tag title `Tuning presets`, the literal paths declared before
  `:slug`; `params = { slug: PresetRef }`:

| Name      | Method and path                            | Payload       | Success                  | Errors                                                                                     |
| --------- | ------------------------------------------ | ------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| list      | GET `/api/tuning/presets`                  | –             | `Schema.Array(Preset)`   | –                                                                                          |
| create    | POST `/api/tuning/presets`                 | `PresetInput` | `Preset`, 201            | `PresetInvalid`, `PresetNameTaken`                                                         |
| importOne | POST `/api/tuning/presets/import`          | `PresetInput` | `Preset`, 201            | `PresetInvalid`, `PresetNotAllowed`                                                        |
| get       | GET `/api/tuning/presets/:slug`            | –             | `Preset`                 | `PresetNotFound`                                                                           |
| update    | PUT `/api/tuning/presets/:slug`            | `PresetInput` | `Preset`                 | `PresetNotFound`, `PresetReadOnly`, `PresetInvalid`, `PresetNameTaken`, `PresetNotAllowed` |
| remove    | DELETE `/api/tuning/presets/:slug`         | –             | 204                      | `PresetNotFound`, `PresetReadOnly`                                                         |
| duplicate | POST `/api/tuning/presets/:slug/duplicate` | –             | `Preset`, 201            | `PresetNotFound`                                                                           |
| exportOne | GET `/api/tuning/presets/:slug/export`     | –             | the source, `text/plain` | `PresetNotFound`                                                                           |

| Error              | Status | Fields                   | Message                                                  |
| ------------------ | ------ | ------------------------ | -------------------------------------------------------- |
| `PresetNotFound`   | 404    | `message`                | `No preset “SLUG”`                                       |
| `PresetNameTaken`  | 409    | `message`                | `A preset named “NAME” already exists`                   |
| `PresetReadOnly`   | 409    | `message`                | `“NAME” is a shipped preset: duplicate it to change it`  |
| `PresetInvalid`    | 422    | `message`, `diagnostics` | `The preset has an error on line N: MESSAGE` (its first) |
| `PresetNotAllowed` | 422    | `message`, `refusals`    | the first refusal's message                              |

- Produces (`app/server/presets/Presets.ts`):

```ts
/** A preset ready to resolve: `held` when its origin holds it to the allow-list. */
export interface PresetUse { readonly id: string; readonly compiled: Compiled; readonly held: boolean }
export class Presets extends Context.Service<Presets, {
  /** The shipped presets in the order of `PRESET_IDS`, then the others by name. */
  readonly list: Effect.Effect<ReadonlyArray<Preset>>;
  readonly get: (slug: string) => Effect.Effect<Preset, PresetNotFound>;
  /** For an estimate or a sweep: fails `PresetInvalid` when the stored source has an error. */
  readonly use: (slug: string) => Effect.Effect<PresetUse, PresetNotFound | PresetInvalid>;
  readonly create: (source: string) => Effect.Effect<Preset, PresetInvalid | PresetNameTaken>;
  readonly importFile: (source: string) => Effect.Effect<Preset, PresetInvalid | PresetNotAllowed>;
  readonly update: (change: { readonly slug: string; readonly source: string }) => Effect.Effect<Preset, PresetNotFound | PresetReadOnly | PresetInvalid | PresetNameTaken | PresetNotAllowed>;
  readonly remove: (slug: string) => Effect.Effect<void, PresetNotFound | PresetReadOnly>;
  readonly duplicate: (slug: string) => Effect.Effect<Preset, PresetNotFound>;
}>()('@llama-webui/app/server/presets/Presets') { static readonly layer: Layer.Layer<Presets, never, PresetsRepo | SqlClient.SqlClient> }
```

`PresetsRepo` (`@llama-webui/app/server/presets/PresetsRepo`, layer on `SqlClient`) holds the SQL only: `list`,
`find(slug)`, `insert`, `update`, `remove`.

- Produces (`attachment.ts`): `textAttachment: (file: { readonly filename: string; readonly body: string }) =>
  HttpServerResponse` — `text/plain; charset=utf-8`, the same `content-disposition` as `attachment`. The endpoint's
  success is `Schema.String.pipe(HttpApiSchema.asText())`.

**Rules:**

| Where     | Rule                                                                                                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Table     | `tuning_presets(id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, source TEXT NOT NULL, origin TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`, one `statements(…)` entry `0019_tuning_presets`. |
| A save    | The source compiles without an error, else `PresetInvalid` with every error. A name longer than 80 characters is the diagnostic `a preset's name is at most 80 characters`, at the name.                                                        |
| Names     | Unique with case ignored, the five shipped names included, checked inside the writing transaction; an update may keep its own name.                                                                                                             |
| Slugs     | `slugOf(name)` at creation; taken or shipped: `-2`, `-3`… An update never changes it.                                                                                                                                                           |
| Import    | Origin `file`. `refusedNames` not empty: `PresetNotAllowed`. A taken name: the source is `renamed` to ` (copy)`, ` (copy 2)`… (the rule of `ProfilesRepo.duplicate`).                                                                           |
| Update    | A shipped slug: `PresetReadOnly`. Origin `file`: `refusedNames` again. The origin never changes.                                                                                                                                                |
| Duplicate | Of any preset, shipped included: origin `local`, the source `renamed` to the first free copy name.                                                                                                                                              |
| Remove    | A shipped slug: `PresetReadOnly`. Nothing else is checked: a sweep keeps its snapshot.                                                                                                                                                          |
| Reading   | A stored source is compiled when it is read; with an error the preset is listed with its diagnostics, and `use` fails `PresetInvalid`.                                                                                                          |
| Export    | The source as is, file name `SLUG.preset`.                                                                                                                                                                                                      |

- [ ] **Step 1: Write the failing tests**

```ts
// packages/webui-shared/src/presets.test.ts
it.each([
  ['Coding agent', 'coding-agent'],
  ['  Agent & RAG  ', 'agent-rag'],
  ['Été 2026', 'ete-2026'],
  ['🎯', 'preset'],
  ['a'.repeat(80), 'a'.repeat(48)],
  ['x - ' + 'y'.repeat(60), `x-${'y'.repeat(46)}`],
])('the slug of %s is %s (#176)', (name, slug) => assert.strictEqual(slugOf(name), slug));
it('a slug is a preset reference (#176)', () => {
  for (const name of ['Coding agent', '🎯', 'a'.repeat(80), '--x--']) assert.isTrue(Schema.is(PresetRef)(slugOf(name)), name);
});

// app/server/presets/Presets.test.ts — layer(fresh)('Presets', …), a database in memory per test
const source = (name: string, body = 'ub = 512') => `preset "${name}"\n${body}\n`;
const pick = (p: Preset) => ({ slug: p.slug, name: p.name });
it.effect('the five shipped presets come first, then the others by name (#176)', () =>
  Effect.gen(function* () {
    const presets = yield* Presets;
    yield* presets.create(source('Zebra'));
    yield* presets.create(source('alpha'));
    const list = yield* presets.list;
    assert.deepStrictEqual(Arr.map(list, (p) => p.slug), ['chat', 'agent', 'context', 'fit', 'big', 'alpha', 'zebra']);
    assert.deepStrictEqual(Arr.map(list, (p) => p.origin).slice(0, 6), ['shipped', 'shipped', 'shipped', 'shipped', 'shipped', 'local']);
  }));
it.effect('names collide whatever their case, with a shipped name too, and slugs never do (#176)', () =>
  Effect.gen(function* () {
    const presets = yield* Presets;
    assert.strictEqual((yield* presets.create(source('coding agent'))).slug, 'coding-agent');
    assert.strictEqual((yield* Effect.flip(presets.create(source('Coding Agent'))))._tag, 'PresetNameTaken');
    assert.strictEqual((yield* Effect.flip(presets.create(source('responsive chat'))))._tag, 'PresetNameTaken');
    assert.strictEqual((yield* presets.create(source('Coding-Agent'))).slug, 'coding-agent-2');
    assert.strictEqual((yield* presets.create(source('chat'))).slug, 'chat-2');
    assert.strictEqual((yield* presets.create(source('🎯'))).slug, 'preset');
    const long = yield* Effect.flip(presets.create(source('n'.repeat(81))));
    assert.strictEqual(long._tag === 'PresetInvalid' ? long.diagnostics[0]?.message : '', "a preset's name is at most 80 characters");
  }));
it.effect('a rename keeps the slug, and a copy of a copy finds a free name (#176)', () =>
  Effect.gen(function* () {
    const presets = yield* Presets;
    const a = yield* presets.create(source('A'));
    assert.deepStrictEqual(pick(yield* presets.update({ slug: a.slug, source: source('B') })), { slug: 'a', name: 'B' });
    const copy = yield* presets.duplicate('agent');
    assert.deepStrictEqual(pick(copy), { slug: 'agent-rag-copy', name: 'Agent & RAG (copy)' });
    assert.strictEqual(copy.origin, 'local');
    assert.strictEqual((yield* presets.duplicate('agent')).name, 'Agent & RAG (copy 2)');
    assert.strictEqual((yield* presets.duplicate(copy.slug)).name, 'Agent & RAG (copy) (copy)');
  }));
it.effect('a shipped preset is read-only (#176)', () =>
  Effect.gen(function* () {
    const presets = yield* Presets;
    assert.strictEqual((yield* Effect.flip(presets.update({ slug: 'chat', source: source('X') })))._tag, 'PresetReadOnly');
    assert.strictEqual((yield* Effect.flip(presets.remove('chat')))._tag, 'PresetReadOnly');
    assert.strictEqual((yield* Effect.flip(presets.remove('nope')))._tag, 'PresetNotFound');
  }));
it.effect('an imported preset is held to the list, when it comes and when it is edited; its copy is free (#176)', () =>
  Effect.gen(function* () {
    const presets = yield* Presets;
    const refused = yield* Effect.flip(presets.importFile(source('In', 'flag "--alias" = "x"')));
    assert.deepStrictEqual(refused._tag === 'PresetNotAllowed' ? refused.refusals : [], [
      { kind: 'flag', name: '--alias', message: '--alias is not a flag an imported preset can set' },
    ]);
    const kept = yield* presets.importFile(source('In', 'flag "--jinja"'));
    assert.strictEqual(kept.origin, 'file');
    assert.strictEqual((yield* presets.importFile(source('In', 'flag "--jinja"'))).name, 'In (copy)');
    assert.strictEqual((yield* Effect.flip(presets.update({ slug: kept.slug, source: source('In', 'env "LLAMA_ARG_ALIAS" = "x"') })))._tag, 'PresetNotAllowed');
    const mine = yield* presets.duplicate(kept.slug);
    assert.strictEqual((yield* presets.update({ slug: mine.slug, source: source('Mine', 'flag "--alias" = "x"') })).origin, 'local');
    assert.isTrue((yield* presets.use(kept.slug)).held);
    assert.isFalse((yield* presets.use(mine.slug)).held);
  }));
it.effect('a stored source that no longer compiles is listed with its error and cannot be used (#176)', () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO tuning_presets(slug, name, source, origin, created_at, updated_at) VALUES ('old', 'Old', ${'preset "Old"\nub = nope(1)'}, 'local', 1, 1)`;
    const presets = yield* Presets;
    const old = Arr.findFirst(yield* presets.list, (p) => p.slug === 'old');
    assert.strictEqual(Option.getOrThrow(old).diagnostics[0]?.severity, 'error');
    assert.strictEqual((yield* Effect.flip(presets.use('old')))._tag, 'PresetInvalid');
    assert.strictEqual((yield* presets.duplicate('old')).name, 'Old (copy)');
  }));
```

`http.test.ts`, over raw HTTP against the built routes (`send`, as `profiles/http.test.ts`): `POST` with a source of
65537 characters is 400 `RequestInvalid` `Invalid data: a preset is at most 65536 characters (source)`; a source
with an error is 422 with `diagnostics`; `GET /api/tuning/presets/Bad_Slug` is 404 `RouteNotFound`;
`GET …/agent/export` answers `text/plain; charset=utf-8`, `content-disposition` naming `agent.preset`, and the
shipped source byte for byte; `DELETE` answers 204 and a second one 404.

`Db.test.ts`: the two counts become 19; `'a database of the version before opens with an empty tuning_presets table
(#176)'` on `fixtures/legacy-v17.sqlite`.

- [ ] **Step 2: Run** `pnpm exec vitest run packages/webui-shared app/server/presets app/server/db` — FAIL.
- [ ] **Step 3: Implement** the schemas, the group (each endpoint with its `summary` and `description`, each error
      with a described status), the migration, the repository, the service and the handlers. Register: `.add(PresetsApi)`
      in `Api.ts`, `PresetsHandlers` in `ApiRoutes`, both layers in `Services` and `ServicesTest`, the entry
      `{ path: 'app/server/presets/', moves: ['wire', 'pages', 'api'] }` in `AFFECTED`.
- [ ] **Step 4: Contract.** Hand-written cases, after the tuning ones: the list (`read`), a creation (`write`), the
      same name again (`refusal`), a source with an error (`violation`), an import outside the list (`refusal`), an
      import inside it (`write`), an update of `chat` (`refusal`), a duplicate of `agent` (`write`), its export
      (`read`), its deletion (`write`). No case names a preset `abc` or `999999` (the matrix uses them as unknown
      slugs). `openapi.test.ts`: 16 tags, 75 operations, the new models. Regenerate the golden and read its diff.
- [ ] **Step 5: Run** `pnpm exec vitest run packages/webui-shared app/server/presets app/server/db
  app/server/contract scripts/profiling` — PASS. `pnpm lint && pnpm check` — clean.
- [ ] **Step 6: Commit** `feat: Custom tuning presets are stored, served, duplicated, exported and imported under an allow-list (#176)`

---

### Task 3: An estimate, a plan and a sweep take any preset; its pins, flags and variables come with the estimate

**Files:**

- Modify: `packages/webui-shared/src/tuning.ts` (`PresetEmits`, `Estimate`, `EstimateRequest`), `src/sweep.ts`
  (`SweepSpec.preset`), `src/presets.ts` (`PresetEvaluation`), `src/api/TuningApi.ts`, `src/api/SweepsApi.ts`
- Modify: `app/server/tuning/{recommend,estimate,http}.ts`, `app/server/bench/http.ts`,
  `app/server/tuning/parity.test.ts` (reads only), `app/server/testing/{bench,tuning}.ts`,
  `app/server/contract/{cases.ts,golden.json}`
- Test: `app/server/tuning/recommend.test.ts` (create), `app/server/tuning/http.test.ts`,
  `app/server/bench/http.test.ts`, `app/server/bench/SweepsRepo.test.ts`

**Interfaces:**

- Consumes: `PresetUse`, `Presets.use` (Task 2); `refusedValues`, `Emits.entries` (Task 1).
- Produces (`tuning.ts`):

```ts
/** A flag a preset sets: its name as written, its value or null for a switch. */
export const PresetFlag = Schema.Struct({ flag: Schema.String, value: Schema.NullOr(Schema.String) }); // identifier 'PresetFlag'
/** What a preset sets beside its objective: the parameters it pins, its flags in source order, its variables. */
export const PresetEmits = Schema.Struct({
  pins: BenchParams,
  flags: Schema.Array(PresetFlag),
  env: Schema.Record(Schema.String, Schema.String),
}); // identifier 'PresetEmits'
// Estimate: `preset: PresetRef` (was PresetId), and `emits: PresetEmits`
// EstimateRequest.preset and SweepSpec.preset: PresetRef
```

- Produces (`presets.ts`):

```ts
/** A preset resolved on a machine and a model: each part null when it failed, its errors in `diagnostics`. */
export const PresetEvaluation = Schema.Struct({
  /** The compiler's diagnostics, then the errors of each resolution, in source order, none twice. */
  diagnostics: Schema.Array(Diagnostic),
  /** Only for a preset held to the allow-list. */
  refusals: Schema.Array(PresetRefusal),
  objective: Schema.NullOr(Objective),
  pins: Schema.NullOr(BenchParams),
  /** Null unless the objective, the pins, the flags, the variables and the search space all resolved. */
  estimate: Schema.NullOr(Estimate),
  /** The score a sweep would keep. */
  score: Schema.NullOr(Schema.String),
}); // identifier 'PresetEvaluation'
```

- Produces (`recommend.ts`):

```ts
export type RecommendInput = Omit<EstimateInput, 'objective' | 'preset'> & { readonly software: SoftwareInfo; readonly preset: PresetUse };
/** Every stage of a preset on a machine and a model. */
export const evaluatePreset: (input: RecommendInput) => PresetEvaluation;
/** The estimate under a preset, or why the preset does not resolve here. */
export const recommend: (input: RecommendInput) => Result.Result<Estimate, Pick<PresetEvaluation, 'diagnostics' | 'refusals'>>;
/** What a sweep keeps of a preset (replaces `shippedSnapshot`). */
export const presetSnapshot: (o: { readonly preset: PresetUse; readonly hw: TuningHardware; readonly model: ModelInfo; readonly software: SoftwareInfo }) => Result.Result<PresetSnapshot, ReadonlyArray<Diagnostic>>;
/** A shipped preset as a `PresetUse`. */
export const shippedUse: (id: PresetId) => PresetUse;
```

- Produces: `estimate`, `plan` (`TuningApi`) and `create` (`SweepsApi`) also answer `PresetNotFound`,
  `PresetInvalid` and `PresetNotAllowed`.

**Rules:**

| Where        | Rule                                                                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order        | `resolveObjective` and `resolvePins`; then `estimate({ …, objective, pinned: { ...pins, ...input.pinned } })`; then `resolveEmits` and `resolveSpace` on the estimate; then `snapshot` for the score.      |
| The estimate | `emits` is `{ pins, flags: entries, env }` as resolved (the pins as the preset set them, a user's pin over one or not; the flags from `Emits.entries`). `serverArgs` stays the recommendation's own flags. |
| Held         | For a `held` preset, `refusedValues(emits)` goes to `refusals`, and the estimate is null.                                                                                                                  |
| Failures     | `recommend` fails when a diagnostic is an error or a refusal exists. A handler answers `PresetNotAllowed` when there is a refusal, else `PresetInvalid`.                                                   |
| A sweep      | `create` takes `presetSnapshot` before anything is written: a failure answers 422 and no row exists. Nothing else of the preset is read there: its flags and variables come in the spec (Task 5).          |
| Parity       | `parity.test.ts` reads `recommend` through `shippedUse` and `Result.getOrThrow`, sets `emits` aside from what it compares, and asserts it is `{ pins: {}, flags: [], env: {} }`.                           |

- [ ] **Step 1: Write the failing tests**

```ts
// app/server/tuning/recommend.test.ts — `input`: the first case of TUNING_CASES with two cards or more; `cards`: how many `gpus` its context has
const use = (body: string, held = false): PresetUse => ({ id: 'x', compiled: compile(`preset "x"\n${body}`), held });
it("a preset's pins sit under the user's, and what it sets comes with the estimate (#176)", () => {
  const preset = use('pin t = 4\npin sm = tensor\nflag "--jinja"\nflag "-np" = 2\nenv "GGML_CUDA_P2P" = 1');
  const e = Result.getOrThrow(recommend({ ...input, software: NO_SOFTWARE, preset, pinned: { t: 8 } }));
  assert.strictEqual(e.params.t, 8);
  assert.strictEqual(e.params.sm, 'tensor');
  assert.deepStrictEqual(e.emits, {
    pins: { t: 4, sm: 'tensor' },
    flags: [{ flag: '--jinja', value: null }, { flag: '-np', value: '2' }],
    env: { GGML_CUDA_P2P: '1' },
  });
  assert.strictEqual(e.preset, 'x');
});
it('a shipped preset sets nothing beside its objective (#176)', () => {
  for (const id of PRESET_IDS)
    assert.deepStrictEqual(Result.getOrThrow(recommend({ ...input, software: NO_SOFTWARE, preset: shippedUse(id) })).emits, { pins: {}, flags: [], env: {} }, id);
});
it('a preset that fails on this machine fails the estimate at its line (#176)', () => {
  const r = recommend({ ...input, software: NO_SOFTWARE, preset: use('ub = 512 / count(gpus where backend == "Nope")') });
  assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure.diagnostics, (d) => [d.line, d.message]) : [], [[2, 'division by zero']]);
  const pin = recommend({ ...input, software: NO_SOFTWARE, preset: use('pin t = count(gpus) - 99') });
  assert.match(Result.isFailure(pin) ? (pin.failure.diagnostics[0]?.message ?? '') : '', /^t: /);
});
it('what resolved is kept beside what did not (#176)', () => {
  const e = evaluatePreset({ ...input, software: NO_SOFTWARE, preset: use('ub = 1024\nflag "--alias" = 1 / (estimate.ctx - estimate.ctx)\nscore = tg * count(gpus)') });
  assert.strictEqual(e.objective?.ub, 1024);
  assert.deepStrictEqual(e.pins, {});
  assert.isNull(e.estimate);
  assert.strictEqual(e.score, `tg * ${cards}`);
  assert.deepStrictEqual(Arr.map(e.diagnostics, (d) => d.message), ['division by zero']);
});
it('an imported preset whose value leaves the list is refused when it is evaluated (#176)', () => {
  const body = 'flag "--threads-batch" = cpu.logicalThreads * 1000';
  const r = recommend({ ...input, software: NO_SOFTWARE, preset: use(body, true) });
  assert.match(Result.isFailure(r) ? (r.failure.refusals[0]?.message ?? '') : '', /^--threads-batch: expected an integer from 1 to 1024, got “/);
  assert.isTrue(Result.isSuccess(recommend({ ...input, software: NO_SOFTWARE, preset: use(body) })));
});
```

`app/server/tuning/http.test.ts` (raw HTTP): `POST /api/tuning/estimate` with `preset: 'nope'` is 404
`PresetNotFound` `No preset “nope”`; with `preset: 'No Pe'` 400 `RequestInvalid` `unknown preset`; with a created
preset whose body is `ub = 512 / count(gpus where backend == "Nope")` 422 `PresetInvalid` with one diagnostic on
line 2; with a created preset that pins `t = 4`, 200 and `emits.pins` `{ t: 4 }`.

`app/server/bench/http.test.ts`: `'a sweep whose preset fails on this machine is refused, and no sweep is stored
(#176)'` (422, the list of sweeps unchanged).

`app/server/bench/SweepsRepo.test.ts`: `"a sweep's ranking survives the deletion of its preset (#176)"` — a preset
with `score = tg * 2 + pp / 100` is created, its `presetSnapshot` stored with a sweep, the preset removed: the sweep
read back has the same `spec.preset`, and `rankRuns(runs, { score: scoreFn(sweep.spec.preset.score), ctx })` gives
the same order as before the deletion. The test `preset: 'chat'` in a stored `spec_json` (the legacy literal) stays
green; add it if the file has none: `'a sweep stored with the literal of a shipped preset opens with its frozen
snapshot (#176)'`.

- [ ] **Step 2: Run** `pnpm exec vitest run app/server/tuning app/server/bench` — FAIL.
- [ ] **Step 3: Implement.** `Presets` joins the services the tuning and the sweeps handlers take. Every fixture and
      caller that built an `Estimate` or passed a `PresetId` follows the types (`pnpm check` lists them).
- [ ] **Step 4: Run** `pnpm exec vitest run app/server packages/webui-shared` — PASS, `parity.test.ts` included,
      `git diff --stat -- app/server/tuning/parity.golden.json` empty. Regenerate the contract golden and read its
      diff (`emits` in the estimate, the three errors in three operations, an unknown preset now 404).
- [ ] **Step 5: Commit** `feat: An estimate and a sweep take any preset, whose pins, flags and variables come with the estimate (#176)`

---

### Task 4: `context` and `evaluate`

**Files:**

- Modify: `packages/webui-shared/src/presets.ts` (`PresetContext` moved here, `PresetMachine`,
  `PresetEvaluateRequest`), `packages/webui-presets/src/context.ts` (reads the schema from the shared package, keeps
  `DEVICE_ROLES`' users, `RUN_ROOTS`, `ROOT_STAGES`, `typeOfSchema` and its exports), `src/api/PresetsApi.ts`,
  `src/api/openapi.test.ts`
- Modify: `app/server/presets/http.ts`, `http.test.ts`, `app/server/contract/{cases.ts,golden.json}`

**Interfaces:**

- Produces (`presets.ts`): `PresetContext` (the schema of the package, unchanged field for field, with an identifier
  and a description), `PresetMachine` (the same without `estimate`: what a preset reads before the estimate), and

```ts
export const PresetEvaluateRequest = Schema.Struct({
  source: PresetInput.fields.source,
  /** Held to the allow-list, as an imported preset is. */
  held: Schema.optionalKey(Schema.Boolean),
  modelPath: ModelPath,
  mmprojPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  draftPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  pinned: Schema.optionalKey(BenchParams),
}); // identifier 'PresetEvaluateRequest', messageUnexpectedKey 'unknown key'
```

- Produces (`PresetsApi`, declared before `:slug`):

| Name     | Method and path                     | Request                              | Success            | Errors            |
| -------- | ----------------------------------- | ------------------------------------ | ------------------ | ----------------- |
| context  | GET `/api/tuning/presets/context`   | query `model`, and `mmproj`, `draft` | `PresetMachine`    | `ModelLoadErrors` |
| evaluate | POST `/api/tuning/presets/evaluate` | payload `PresetEvaluateRequest`      | `PresetEvaluation` | `ModelLoadErrors` |

`evaluate` never fails on the preset: a source that does not compile answers 200 with its diagnostics and every part
null. It writes nothing and keeps no estimate for the checks.

- [ ] **Step 1: Write the failing tests** in `app/server/presets/http.test.ts` (the model of the tuning tests):
  - `'the context is what a preset reads before the estimate (#176)'`: `Schema.is(PresetMachine)` on the reply, the
    model's `name` is the fixture's, no `estimate` key.
  - `'evaluate answers every part of a preset that resolves (#176)'`: the source of `agent` with
    `pin t = 4` and `flag "--jinja"` added gives `objective.ub` 2048, `pins` `{ t: 4 }`, `estimate.emits.flags`
    `[{ flag: '--jinja', value: null }]`, `estimate.space.ub` `[512, 2048]`, `score` `'0.6 * pp + 0.4 * tg'`, no diagnostic.
  - `'evaluate answers the diagnostics of a source that does not compile, and nothing else (#176)'`:
    `preset "x"\nub = nope(1)` gives one error on line 2 and four nulls.
  - `'evaluate holds a preset to the list when asked (#176)'`: `flag "--threads-batch" = 5000` with `held: true`
    gives one refusal and a null estimate; without `held`, an estimate.
  - `'the context of a model that is not there is the error of an estimate (#176)'`: the same tag and status as
    `POST /api/tuning/estimate` on that path.
  - `packages/webui-presets/src/context.test.ts` stays green untouched (the types the checker reads do not change).
- [ ] **Step 2: Run** `pnpm exec vitest run app/server/presets packages/webui-presets` — FAIL.
- [ ] **Step 3: Implement.** Both handlers load their inputs as the estimate does (`loadTuningInputs`).
- [ ] **Step 4: Contract.** Two hand-written successes with `{ machine: true }`, and `evaluate` on a source with an
      error (a `read`: 200). `openapi.test.ts`: 77 operations, the new models. Regenerate the golden, read its diff.
- [ ] **Step 5: Run** `pnpm exec vitest run app/server packages` — PASS. `pnpm lint && pnpm check` — clean.
- [ ] **Step 6: Commit** `feat: A preset's context and its evaluation on a machine and a model (#176)`

---

### Task 5: The picker lists every preset, and what a preset sets is shown, chosen and applied

**Files:**

- Create: `app/src/lib/presets.ts`, `app/src/lib/presets.test.ts`, `app/src/lib/presetEmits.ts`,
  `app/src/lib/presetEmits.test.ts`, `app/src/features/tuning/PresetChanges.tsx` (the dialog)
- Modify: `packages/webui-shared/src/args.ts` (`flagsUnder`), `src/args.test.ts`
- Modify: `app/src/lib/tuning.ts`, `app/src/lib/tuning.test.ts`
- Modify: `app/src/features/tuning/{TuningPage,PresetPicker,RecommendationCard,PlanTable}.tsx`, `actions.ts`
- Create: `app/src/features/tuning/actions.test.ts` if the file has none

**Interfaces:**

- Consumes: `Preset`, `api.presets.*` (Task 2), `Estimate.emits` (Task 3).
- Produces (`args.ts`):

```ts
/**
 * `under` without the flags `over` sets, then `over`: the order of a command line, where the last flag wins.
 * `dropped` lists the flags of `under` that `over` replaces.
 */
export function flagsUnder(under: ReadonlyArray<string>, over: ReadonlyArray<string>, namesOf?: (flag: string) => ReadonlyArray<string>): { readonly args: Array<string>; readonly dropped: Array<string> };
```

- Produces (`lib/presetEmits.ts`), pure, without the preset package:

```ts
/** What the user chose for one name: absent, the default (added, or replaced by the page's). */
export type EmitChoice = 'leave-out' | 'force';
export interface EmitChoices {
  readonly flags: Readonly<Record<string, EmitChoice>>;
  readonly env: Readonly<Record<string, EmitChoice>>;
}
/** One change a preset makes, as the dialog lists it. */
export interface EmitLine {
  readonly kind: 'flag' | 'env';
  readonly name: string;
  /** The preset's value: null for a switch. */
  readonly value: string | null;
  /** What the page sets under that name (`-np 2`, a variable's value), null when it sets nothing. */
  readonly yours: string | null;
  readonly status: 'added' | 'replaced' | 'left-out' | 'forced';
}
/**
 * A preset's flags and variables applied to the page's, with the user's choices: the arguments and the variables
 * that run, and one line per flag and variable of the preset, in its order (flags first).
 */
export const applyEmits: (o: {
  readonly emits: PresetEmits;
  readonly serverArgs: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly choices: EmitChoices;
  readonly namesOf?: (flag: string) => ReadonlyArray<string>;
}) => { readonly args: Array<string>; readonly env: Record<string, string>; readonly lines: ReadonlyArray<EmitLine> };
```

`args`: the preset's flags that are neither left out nor forced, then the page's flags without those a forced flag
sets, then the forced flags (`flagsUnder` twice). `env`: the preset's variables neither left out nor forced, then
the page's, then the forced ones. `force` on a line the page does not set is `added`; `leave-out` on a replaced
line changes nothing that runs and shows `left-out`.

- Produces (`lib/presets.ts`): the store `usePresets` (`presets`, `loaded`, `reload()`, registered by
  `debugStore('presets', …)`), `presetName(presets, slug): string` (the slug when it is not listed),
  `badgesOf(preset): ReadonlyArray<'dynamic' | 'imported' | 'invalid'>`, and `duplicatePreset(slug)`,
  `removePreset(slug)`, `savePreset(slug, source)`, `importPreset(source)`, each a `call` that reloads the list.
- Produces (`lib/tuning.ts`): `preset: string`, `setPreset(slug: string)` (clears the choices);
  `emitChoices: EmitChoices`, `chooseEmit(kind: 'flag' | 'env', name: string, choice: EmitChoice | null)`,
  `resetEmitChoices()`;
  `sweepSpecOf(state, modelPath, options?: { readonly presetName?: string; readonly namesOf?: (flag: string) =>
  ReadonlyArray<string> })`; `launch(options: { readonly presetName: string; readonly namesOf?: …; readonly
  stopServer?: boolean })`; `presetGone(slugs: ReadonlyArray<string>)`, which selects `chat` when the selected preset
  is not in `slugs`.

**Rules:**

| Where                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A sweep's spec       | `serverArgs`: `withCtx(applied.args, estimate.ctx)`; `env`: `applied.env`, where `applied = applyEmits({ emits: estimate.emits, serverArgs: state.serverArgs, env: state.env, choices: state.emitChoices, namesOf })`. Without an estimate: as today.                                                                                                                                                                           |
| A created profile    | `args`: `mergeFlags(e.serverArgs, applied.args, namesOf).args`; `env`: `{ ...origin?.env, ...applied.env }`. Its name takes `presetName`. `benchFromEstimate` passes the same flags and variables to the Benchmark page.                                                                                                                                                                                                        |
| The picker           | One radio row per preset of `usePresets` (name, description, badges `dynamic`, `imported`, `invalid`), and a menu per row: **Edit** (a `local` or `file` preset) or **View source** (a shipped one), **Duplicate**, **Export** (a link to the export endpoint, `download`), **Delete…** (not shipped, a `ConfirmDialog`). Edit and View open the editor of Task 7; until then the item is disabled. Duplicate selects the copy. |
| The recommendation   | When `estimate.emits` sets something, a block "From the preset": its pins as read-only badges (one the user pinned over is not listed), then its flags and variables as `applyEmits` lines (a replaced or left-out one struck through), a count of what is replaced, left out or forced, and **Review changes…**, which opens the dialog.                                                                                       |
| The dialog           | `PresetChanges.tsx`, a `Dialog` titled `Changes from “NAME”`: a table of the lines (Name, Preset, Yours, Runs), each with its control: an added line a `Switch` "Apply"; a replaced one a `Select` **Keep yours** / **Use the preset's**. A choice applies at once (the store), the plan and the sweep's spec follow. Footer: **Reset choices** (disabled with none) and **Done**. With no line, no button.                     |
| A preset that leaves | After each `reload`, `presetGone` runs: a deleted preset selected on the page gives way to `chat`. An estimate's `PresetInvalid` or `PresetNotFound` shows as the estimate's error, as any other.                                                                                                                                                                                                                               |
| Loading              | `TuningPage` loads the presets with the hardware; the picker shows nothing but its card until they are there.                                                                                                                                                                                                                                                                                                                   |

- [ ] **Step 1: Write the failing tests**

```ts
// packages/webui-shared/src/args.test.ts
const namesOf = (f: string) => (f === '-np' || f === '--parallel' ? ['-np', '--parallel'] : [f]);
it('the flags under others come first, without those the others set by any name (#176)', () => {
  assert.deepStrictEqual(flagsUnder(['--jinja', '--parallel', '4', '--numa', 'distribute'], ['-np', '2', '--mlock'], namesOf), {
    args: ['--jinja', '--numa', 'distribute', '-np', '2', '--mlock'],
    dropped: ['--parallel'],
  });
  assert.deepStrictEqual(flagsUnder(['--jinja'], []), { args: ['--jinja'], dropped: [] });
  assert.deepStrictEqual(flagsUnder([], ['--mlock']), { args: ['--mlock'], dropped: [] });
});

// app/src/lib/presetEmits.test.ts
const EMITS = {
  pins: {},
  flags: [{ flag: '--jinja', value: null }, { flag: '--parallel', value: '4' }, { flag: '--numa', value: 'distribute' }],
  env: { A: 'preset', B: 'preset' },
};
const NONE = { flags: {}, env: {} };
const page = { serverArgs: ['-np', '2', '--mlock'], env: { B: 'page' }, namesOf };
it("by default a preset's flags and variables sit under the page's, each line saying what runs (#176)", () => {
  const r = applyEmits({ emits: EMITS, ...page, choices: NONE });
  assert.deepStrictEqual(r.args, ['--jinja', '--numa', 'distribute', '-np', '2', '--mlock']);
  assert.deepStrictEqual(r.env, { A: 'preset', B: 'page' });
  assert.deepStrictEqual(Arr.map(r.lines, (l) => [l.kind, l.name, l.value, l.yours, l.status]), [
    ['flag', '--jinja', null, null, 'added'],
    ['flag', '--parallel', '4', '-np 2', 'replaced'],
    ['flag', '--numa', 'distribute', null, 'added'],
    ['env', 'A', 'preset', null, 'added'],
    ['env', 'B', 'preset', 'page', 'replaced'],
  ]);
});
it('the user leaves out what a preset adds and forces what the page replaces (#176)', () => {
  const choices = { flags: { '--jinja': 'leave-out', '--parallel': 'force' }, env: { A: 'leave-out', B: 'force' } } as const;
  const r = applyEmits({ emits: EMITS, ...page, choices });
  assert.deepStrictEqual(r.args, ['--numa', 'distribute', '--mlock', '--parallel', '4']);
  assert.deepStrictEqual(r.env, { B: 'preset' });
  assert.deepStrictEqual(Arr.map(r.lines, (l) => l.status), ['left-out', 'forced', 'added', 'left-out', 'forced']);
});
it('a choice for a name the preset no longer sets does nothing, and forcing a line the page does not set adds it (#176)', () => {
  const choices = { flags: { '--gone': 'leave-out', '--numa': 'force' }, env: { GONE: 'force' } } as const;
  const r = applyEmits({ emits: EMITS, ...page, choices });
  assert.deepStrictEqual(r.args, ['--jinja', '-np', '2', '--mlock', '--numa', 'distribute']);
  assert.strictEqual(Arr.findFirst(r.lines, (l) => l.name === '--numa').pipe(Option.map((l) => l.status), Option.getOrNull), 'added');
  assert.strictEqual(r.lines.length, 5);
});

// app/src/lib/tuning.test.ts
it("a sweep's spec carries the preset's flags and variables as the user chose them (#176)", () => {
  const estimate = { ...ESTIMATE, ctx: 8192, emits: { pins: {}, flags: [{ flag: '--jinja', value: null }, { flag: '--parallel', value: '4' }], env: { A: 'preset', B: 'preset' } } };
  useTuning.setState({ estimate, serverArgs: ['-np', '2'], env: { B: 'page' }, preset: 'coding-agent' });
  const spec = sweepSpecOf(useTuning.getState(), '/m/a.gguf', { namesOf });
  // `withCtx` adds the estimate's context where it does today
  assert.deepStrictEqual(spec.serverArgs, withCtx(['--jinja', '-np', '2'], 8192));
  assert.deepStrictEqual(spec.env, { A: 'preset', B: 'page' });
  assert.strictEqual(spec.preset, 'coding-agent');
  useTuning.getState().chooseEmit('flag', '--jinja', 'leave-out');
  assert.deepStrictEqual(sweepSpecOf(useTuning.getState(), '/m/a.gguf', { namesOf }).serverArgs, withCtx(['-np', '2'], 8192));
});
it('choices survive a new estimate and are cleared by another preset (#176)', () => {
  useTuning.getState().chooseEmit('env', 'A', 'leave-out');
  useTuning.setState({ estimate: { ...ESTIMATE, emits: { pins: {}, flags: [], env: { A: 'other value' } } } });
  assert.deepStrictEqual(useTuning.getState().emitChoices.env, { A: 'leave-out' });
  useTuning.getState().setPreset('chat');
  assert.deepStrictEqual(useTuning.getState().emitChoices, { flags: {}, env: {} });
});
it('a preset that is gone gives way to chat, one that is there stays (#176)', () => {
  useTuning.setState({ preset: 'mine' });
  useTuning.getState().presetGone(['chat', 'mine']);
  assert.strictEqual(useTuning.getState().preset, 'mine');
  useTuning.getState().presetGone(['chat']);
  assert.strictEqual(useTuning.getState().preset, 'chat');
});

// app/src/lib/presets.test.ts
it('a preset shows what it is (#176)', () => {
  assert.deepStrictEqual(badgesOf({ ...PRESET, dynamic: true, origin: 'file' }), ['dynamic', 'imported']);
  assert.deepStrictEqual(badgesOf({ ...PRESET, diagnostics: [{ message: 'x', severity: 'error', line: 1, column: 1, length: 1 }] }), ['invalid']);
  assert.deepStrictEqual(badgesOf({ ...PRESET, diagnostics: [{ message: 'x', severity: 'warning', line: 1, column: 1, length: 1 }] }), []);
  assert.strictEqual(presetName([PRESET], 'gone'), 'gone');
});
```

`ESTIMATE` is the file's estimate fixture, `PRESET` a `Preset` of origin `local` without badge.

- [ ] **Step 2: Run** `pnpm exec vitest run --project web --project shared` — FAIL.
- [ ] **Step 3: Implement.** `PresetPicker`, `PlanTable` and `actions.ts` no longer import
      `builtinPresets`/`builtinPreset`: names come from `usePresets`.
- [ ] **Step 4: Run** `pnpm exec vitest run --project web --project shared` — PASS. `pnpm lint && pnpm check`.
- [ ] **Step 5: Try it** on a development server of its own (Task 7, step 5): a preset that sets `--jinja`,
      `-np 4` and a variable, the page's flags holding `-np 2`; the block, the dialog, each choice, the plan's
      command line after each.
- [ ] **Step 6: Commit** `feat: The Tuning page lists every preset, and the user chooses what a preset adds to the command line (#176)`

---

### Task 6: The language tells an editor its colours and its completions

**Files:**

- Create: `packages/webui-presets/src/marks.ts`, `src/marks.test.ts`, `src/complete.ts`, `src/complete.test.ts`
- Modify: `packages/webui-presets/src/index.ts`, `src/properties.test.ts`

**Interfaces:**

- Produces (exported by `index.ts`):

```ts
export type MarkKind = 'keyword' | 'target' | 'string' | 'number' | 'builtin' | 'root' | 'comment';
/** A part of the source an editor colours: offsets in UTF-16 code units, `to` excluded. */
export interface Mark { readonly kind: MarkKind; readonly from: number; readonly to: number }
/** The marks of `source`, in order, none overlapping. A line the lexer stops on keeps its marks up to there. */
export const marks: (source: string) => ReadonlyArray<Mark>;

export interface Completion {
  /** The word being typed, replaced by the item chosen. */
  readonly from: number;
  readonly to: number;
  readonly items: ReadonlyArray<{ readonly label: string; readonly detail: string }>;
}
/** What may be typed at `offset`: nothing inside a string or a comment. */
export const complete: (o: { readonly source: string; readonly offset: number }) => Completion;
```

**Rules:**

| Where                  | Rule                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `keyword`              | A word of `KEYWORDS`, and the words of an expression the parser reserves (`if`, `then`, `else`, `and`, `or`, `not`, `where`, `map`, `sort`, `by`, `it`, `true`, `false`).                                                                                                                                    |
| `target`               | The first word of an objective line, and the field after `pin` or `sweep`.                                                                                                                                                                                                                                   |
| `builtin`              | A name of `SIGNATURES` followed by `(`. `root`: a name of `ROOT_STAGES`. `comment`: from `#` to the end of its line.                                                                                                                                                                                         |
| The word               | `[A-Za-z_][A-Za-z0-9_]*` ending at `offset`; the items are those that start with it, case ignored, each group in the order below, a label once.                                                                                                                                                              |
| Line start             | The statement keywords (`preset description let pin flag env sweep score`, detail `statement`), then the objectives (detail `objective`).                                                                                                                                                                    |
| After `pin` or `sweep` | The fields in `FIELD_ORDER`, detail the flag (`-ngl`).                                                                                                                                                                                                                                                       |
| After `ROOT.`          | The fields of a root that is a record (`cpu`, `ram`, `model`, `software`, `estimate`), detail `show(type)`. Nothing after a root that is a list.                                                                                                                                                             |
| Elsewhere              | The `let`s of the lines before (detail `let`), the roots (detail `show(type)`), the builtins (detail their signature: the name, its parameters between parentheses, `→`, its result by `show`), and, when `where`, `map` or `sort by` stands before the cursor on the line, `it` and the fields of a device. |

- [ ] **Step 1: Write the failing tests**

```ts
// marks.test.ts
it('a source is marked word by word (#176)', () => {
  const source = 'preset "x" # mine\nub = if count(gpus) > 1 then 2048 else 512\npin sm = tensor';
  const seen = Arr.map(marks(source), (m) => [m.kind, source.slice(m.from, m.to)]);
  assert.deepStrictEqual(seen, [
    ['keyword', 'preset'], ['string', '"x"'], ['comment', '# mine'],
    ['target', 'ub'], ['keyword', 'if'], ['builtin', 'count'], ['root', 'gpus'], ['number', '1'],
    ['keyword', 'then'], ['number', '2048'], ['keyword', 'else'], ['number', '512'],
    ['keyword', 'pin'], ['target', 'sm'],
  ]);
});
it('a line that stops the lexer keeps what came before (#176)', () => {
  assert.deepStrictEqual(Arr.map(marks('ub = 512 § 3\nscore = tg'), (m) => m.kind), ['target', 'number', 'keyword', 'root']);
});

// complete.test.ts
const at = (text: string) => complete({ source: text.replace('|', ''), offset: text.indexOf('|') });
const labels = (text: string) => Arr.map(at(text).items, (i) => i.label);
it.each([
  ['preset "x"\nk|', ['kvPreferred']],
  ['preset "x"\npin s|', ['sm']],
  ['preset "x"\nlet big = 1\nub = bi|', ['big']],
  ['preset "x"\nub = count(gpus where to|', ['totalMib']],
  ['preset "x"\ndescription "co|"', []],
  ['preset "x" # co|', []],
  ['preset "x"\nub = gpus.|', []],
])('%s offers %j (#176)', (text, expected) => assert.deepStrictEqual(labels(text), expected));
it('a root that is a record offers its fields, a builtin its signature (#176)', () => {
  const cpu = labels('preset "x"\nub = cpu.|');
  assert.include(cpu, 'physicalCores');
  assert.include(cpu, 'logicalThreads');
  const count = Arr.findFirst(at('preset "x"\nub = cou|').items, (i) => i.label === 'count');
  assert.match(Option.getOrThrow(count).detail, /^count\(.+\) → number$/);
  assert.deepStrictEqual([at('preset "x"\nub = cou|').from, at('preset "x"\nub = cou|').to], [16, 19]);
});

// properties.test.ts — beside the two properties of the file, over the same random texts
it('marks and completions never throw, and marks stay in order within the text (#176)', …);
// for each text: marks ordered, 0 <= from < to <= text.length, no overlap; complete at 20 offsets of the text returns from <= offset <= to
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets` — FAIL.
- [ ] **Step 3: Implement** both on `lexLine`, line by line; neither parses nor checks the program.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets` — PASS. `pnpm lint && pnpm check` — clean.
- [ ] **Step 5: Commit** `feat: The preset language gives an editor its colours and its completions (#176)`

---

### Task 7: The editor, a panel over the Tuning page

**Files:**

- Create, under `app/src/features/tuning/presets/`: `PresetEditor.tsx` (the panel), `PresetCode.tsx` (the code
  field), `MachinePanel.tsx` ("On this machine"), `ContextTree.tsx`, `highlight.tsx`, `highlight.test.ts`,
  `editor.ts`, `editor.test.ts`, `useEvaluation.ts`
- Modify: `app/src/features/tuning/PresetPicker.tsx` (Edit and View open it)

**Interfaces:**

- Consumes: `marks`, `complete`, `compile` (the package); `api.presets.context`, `api.presets.evaluate` (Task 4);
  `savePreset`, `duplicatePreset` (Task 5); `CodeTextarea`, `Sheet`, `ConfirmDialog`.
- Produces (`highlight.tsx`): `highlightPreset(source: string, diagnostics: ReadonlyArray<Diagnostic>): ReactNode` —
  the same characters in the same order, each mark in its tone, each diagnostic's span underlined (an error in the
  destructive token, a warning in the amber tone).
- Produces (`editor.ts`):

```ts
/** The diagnostics the editor shows: the compiler's, then those of the evaluation the compiler did not give, in source order. */
export const shownDiagnostics: (o: { readonly compiled: Compiled; readonly evaluation: PresetEvaluation | null }) => ReadonlyArray<Diagnostic>;
/** The offset of a diagnostic in the source (its line and column are 1-based). */
export const offsetOf: (source: string, d: Pick<Diagnostic, 'line' | 'column'>) => number;
/** Why Save is refused, or null: a shipped preset, no change, an error. */
export const saveBlock: (o: { readonly preset: Preset; readonly draft: string; readonly compiled: Compiled }) => 'read-only' | 'unchanged' | 'errors' | null;
/** The source with `item` in place of the word being typed, and where the cursor goes. */
export const accept: (o: { readonly source: string; readonly completion: Completion; readonly label: string }) => { readonly source: string; readonly cursor: number };
```

- Produces (`useEvaluation.ts`): `useEvaluation(o: { readonly source: string; readonly held: boolean }): {
  readonly evaluation: PresetEvaluation | null; readonly evaluating: boolean; readonly error: string | null }` — the
  page's model, mmproj, draft and pins; 300 ms after the last change; a request that a newer one replaced is aborted
  and never sets the state; null without a model.

**Rules:**

| Where           | Rule                                                                                                                                                                                                                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The panel       | A `Sheet` on the right, as wide as the page allows, the title the preset's name with its badges. Left: the code, then its diagnostics. Right: "On this machine". Footer: **Cancel** and **Save** (a shipped preset: **Close** and **Duplicate to edit**, the code read-only).                                                 |
| The code        | `CodeTextarea` with `highlightPreset`, `spellCheck` off, `fixed`. Completion in a list under the cursor's line as `ArgsEditor` does (cmdk, Tab or the arrows then Enter, Escape closes, no completion during an IME composition), from `complete`; its own list, `ArgsEditor` is not changed.                                 |
| Diagnostics     | Under the code, one line each: `Ln 3, Col 5`, the message, an icon for its severity. A click puts the cursor at `offsetOf` and focuses the code.                                                                                                                                                                              |
| On this machine | Reads (the roots of `compiled.reads`, and "dynamic"); Objective (its six values); Pins; Recommendation (fits or the reason, the context, the KV type, the verdict); Flags; Variables; Search space; Score (as a sweep would keep it); Refusals for a held preset. A part that did not resolve says so and points to the list. |
| Without a model | The right side says `Pick a model on the Tuning page to see this preset on this machine.` and shows Reads only.                                                                                                                                                                                                               |
| The tree        | "What a preset reads here", closed at first: the `context` reply as a tree of names and values (a list shows its length, then its items), fetched when the panel opens with a model.                                                                                                                                          |
| Save            | `savePreset`; on success the list reloads, the estimate is asked again when the preset is the selected one, and the panel closes. `PresetInvalid`: its diagnostics join the list. `PresetNameTaken` and `PresetNotAllowed`: the message, and the refusals, above the footer.                                                  |
| Leaving         | Cancel, Escape or a click outside with a changed draft asks `Discard your changes?` (`Keep editing`, `Discard`). The draft is the panel's state, keyed by the slug.                                                                                                                                                           |

- [ ] **Step 1: Write the failing tests**

```ts
// highlight.test.ts
const text = (source: string, diagnostics: ReadonlyArray<Diagnostic> = []) =>
  renderToStaticMarkup(createElement('pre', null, highlightPreset(source, diagnostics))).replace(/<[^>]+>/g, '');
it('the highlighted source is the source, character for character (#176)', () => {
  // every program of packages/webui-presets/src/testdata/syntax, and three texts that do not parse; the markup's text is unescaped by the test
  for (const source of SOURCES) assert.strictEqual(unescape(text(source, compile(source).diagnostics)), source);
});
it('a diagnostic underlines its span, across a mark when it must (#176)', () => {
  const source = 'preset "x"\nub = nope(1)';
  const html = renderToStaticMarkup(createElement('pre', null, highlightPreset(source, compile(source).diagnostics)));
  assert.match(html, /<span[^>]*underline[^>]*>nope<\/span>/);
});

// editor.test.ts
it('the editor shows a diagnostic once, the compiler first (#176)', () => {
  const compiled = compile('preset "x"\nlet a = 1\nub = 512 / count(gpus where backend == "Nope")');
  const runtime = { message: 'division by zero', severity: 'error' as const, line: 3, column: 6, length: 4 };
  const evaluation = { ...EMPTY_EVALUATION, diagnostics: [...compiled.diagnostics, runtime] };
  assert.deepStrictEqual(Arr.map(shownDiagnostics({ compiled, evaluation }), (d) => d.message), ['a is never read', 'division by zero']);
  assert.deepStrictEqual(shownDiagnostics({ compiled, evaluation: null }), compiled.diagnostics);
});
it('a diagnostic is found in the source (#176)', () => {
  assert.strictEqual(offsetOf('preset "x"\nub = 1', { line: 2, column: 6 }), 16);
  assert.strictEqual(offsetOf('a', { line: 9, column: 9 }), 1);
});
it.each([
  [{ origin: 'shipped' }, 'preset "A"\n', 'read-only'],
  [{ origin: 'local' }, 'preset "A"\n', 'unchanged'],
  [{ origin: 'local' }, 'preset "A"\nub = nope', 'errors'],
  [{ origin: 'local' }, 'preset "A"\nub = 512\n', null],
])('saving %j with %j is %s (#176)', (patch, draft, expected) =>
  assert.strictEqual(saveBlock({ preset: { ...PRESET, source: 'preset "A"\n', ...patch }, draft, compiled: compile(draft) }), expected));
it('a completion replaces the word being typed (#176)', () => {
  const source = 'preset "x"\nub = cou + 1';
  const completion = complete({ source, offset: 19 });
  assert.deepStrictEqual(accept({ source, completion, label: 'count' }), { source: 'preset "x"\nub = count + 1', cursor: 21 });
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project web` — FAIL.
- [ ] **Step 3: Implement** the modules, then the components on them.
- [ ] **Step 4: Run** `pnpm exec vitest run --project web app/server/build.test.ts` — PASS (the client is still cut
      by page and holds no `node:*`). `pnpm lint && pnpm check` — clean.
- [ ] **Step 5: Try it** with `pnpm dev` on a data directory of its own and a port that is not 7860, 7861 or 8080
      (`LLAMA_WEBUI_DATA_DIR`, `LLAMA_WEBUI_PORT`), no model needed: duplicate "Agent & RAG", type an error and see it
      underlined and listed, accept a completion, save, cancel with a change and discard.
- [ ] **Step 6: Commit** `feat: A preset is edited in a panel over the Tuning page, with what it gives on this machine (#176)`

---

### Task 8: A preset is imported from a file, after a review

**Files:**

- Create: `app/src/features/tuning/presets/ImportPreset.tsx` (the button, the file input, the dialog),
  `importFile.ts`, `importFile.test.ts`
- Modify: `app/src/features/tuning/PresetPicker.tsx` (the **Import…** button in the card's header)

**Interfaces:**

- Consumes: `compile`, `refusedNames` (the package), `importPreset` (Task 5), `highlightPreset` (Task 7).
- Produces (`importFile.ts`):

```ts
/** The source a file holds: its byte order mark dropped; or why it is not a preset. */
export const sourceOf: (text: string) => Result.Result<string, string>;
/** What the review shows of a source, and whether it can be accepted. */
export interface Review {
  readonly name: string;
  readonly description: string;
  readonly sets: { readonly pins: ReadonlyArray<string>; readonly flags: ReadonlyArray<string>; readonly env: ReadonlyArray<string>; readonly sweeps: ReadonlyArray<string> };
  readonly reads: ReadonlyArray<string>;
  readonly errors: ReadonlyArray<Diagnostic>;
  readonly refusals: ReadonlyArray<PresetRefusal>;
  readonly acceptable: boolean;
}
export const reviewOf: (source: string) => Review;
```

**Rules:**

| Where      | Rule                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The file   | `.preset` or any text file, read as UTF-8. Refused before any request, as a toast: empty (`FILE is empty`), more than 65536 characters (`FILE is too long for a preset (65536 characters at most)`), a NUL character (`FILE is not a text file`).                                                                             |
| The review | A dialog: the name and the description, "This preset sets" (its pins, flags, variables and swept fields, or `nothing beside its objective`), what it reads, its source (highlighted, read-only, scrolling), its errors and its refusals. **Cancel** and **Import**.                                                           |
| Import     | Disabled with an error or a refusal, which the dialog explains (`An imported preset can only set the flags and the variables of the allow-list.`, a link to the guide). Accepted: `importPreset`, the copy is selected, a toast names it. The server's `PresetInvalid` or `PresetNotAllowed` shows in the dialog: it decides. |

- [ ] **Step 1: Write the failing tests**

```ts
// importFile.test.ts
it('a byte order mark and Windows line ends give the same preset (#176)', () => {
  const plain = 'preset "A"\nub = 512\n';
  const windows = Result.getOrThrow(sourceOf('﻿preset "A"\r\nub = 512\r\n'));
  assert.deepStrictEqual(compile(windows).diagnostics, []);
  assert.deepStrictEqual(reviewOf(windows).sets, reviewOf(plain).sets);
  assert.strictEqual(reviewOf(windows).name, 'A');
});
it.each([
  ['', 'is empty'],
  ['   \n', 'is empty'],
  ['preset "A"\n\u0000', 'is not a text file'],
  [`preset "A"\n# ${'x'.repeat(65_536)}`, 'is too long for a preset (65536 characters at most)'],
])('a file that is not a preset is refused before any request (#176)', (text, reason) =>
  assert.deepStrictEqual(sourceOf(text), Result.fail(reason)));
it('the review tells what a preset sets and whether it may come in (#176)', () => {
  const ok = reviewOf('preset "A"\ndescription "d"\npin sm = tensor\nflag "--jinja"\nenv "GGML_CUDA_P2P" = 1\nsweep ub = [512]');
  assert.deepStrictEqual(ok.sets, { pins: ['sm'], flags: ['--jinja'], env: ['GGML_CUDA_P2P'], sweeps: ['ub'] });
  assert.isTrue(ok.acceptable);
  const refused = reviewOf('preset "A"\nflag "--alias" = "x"');
  assert.deepStrictEqual(Arr.map(refused.refusals, (r) => r.name), ['--alias']);
  assert.isFalse(refused.acceptable);
  assert.isFalse(reviewOf('preset "A"\nub = nope').acceptable);
  assert.isTrue(reviewOf('preset "A"\nlet a = 1').acceptable); // a warning never stops an import
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project web` — FAIL.
- [ ] **Step 3: Implement.** `sourceOf` returns the reason without the file's name; the component puts the name in
      front.
- [ ] **Step 4: Run** `pnpm exec vitest run --project web` — PASS. `pnpm lint && pnpm check` — clean.
- [ ] **Step 5: Try it** on the instance of Task 7: export a preset, import the file (it comes as ` (copy)`), import
      a file that sets `flag "--alias" = "x"` (refused in the dialog).
- [ ] **Step 6: Commit** `feat: A preset is imported from a file after a review of what it sets (#176)`

---

### Task 8b: A preset is imported from a URL, after the same review

**Spec:** `docs/superpowers/specs/2026-12-01-preset-import-url-design.md` (the owner sets L4 aside for this).

**Files:**

- Modify: `packages/webui-shared/src/presets.ts` (`PresetFetchRequest`, `PresetFetched`),
  `packages/webui-shared/src/api/PresetErrors.ts` (`PresetFetchFailed`), `packages/webui-shared/src/api/PresetsApi.ts`
  (`fetchOne`), `packages/webui-shared/src/index.ts` (exports)
- Create: `app/server/presets/PresetFetch.ts`, `app/server/presets/PresetFetch.test.ts`; modify
  `packages/webui-shared/src/presets.test.ts` (`isPresetUrl`)
- Modify: `app/server/presets/http.ts` (handler), `app/server/App.ts` and `app/server/testing/services.ts`
  (`PresetFetch.layer` in `Services` and `ServicesTest`), `app/server/contract/cases.ts` and `golden.json`
- Modify: `app/src/lib/presets.ts` (`fetchPreset`), `app/src/features/tuning/presets/ImportPreset.tsx` (the menu, the
  review takes a source and where it came from); create `app/src/features/tuning/presets/FetchPreset.tsx` (the dialog
  of the address)
- Modify: `CLAUDE.md` ("Requêtes sortantes": `PresetFetch` beside `LlamaHttp` and `HfHttp`)

**Interfaces:**

- Consumes: `importPreset`, `sourceOf`, `reviewOf`, the review dialog (Task 8); `proxyEnv`, `isTestOffline`,
  `offlineClient` (`app/server/http/proxyEnv.ts`).
- Produces:

```ts
// packages/webui-shared/src/presets.ts
/** A raw GitHub or gist link: `https:`, host raw.githubusercontent.com or gist.githubusercontent.com, no user, no port. */
export const isPresetUrl: (url: string) => boolean;
/** `{ url }`: 2048 characters at most and `isPresetUrl`, else `Invalid URL: expected a raw GitHub or gist link
 *  (https://raw.githubusercontent.com/… or https://gist.githubusercontent.com/…)`. */
export const PresetFetchRequest: Schema.Struct<{ url: /* PresetUrl */ }>;
/** What a fetch read: the address actually read (redirects followed) and its text, undecided. */
export const PresetFetched: Schema.Struct<{ url: Schema.String; source: Schema.String }>;
// PresetErrors.ts: 502, `{ message }`
export class PresetFetchFailed extends Schema.TaggedError<…>()('PresetFetchFailed', { message: Schema.String }, …) {}
// PresetsApi: HttpApiEndpoint.post('fetchOne', '/api/tuning/presets/fetch',
//   { payload: PresetFetchRequest, success: PresetFetched, error: PresetFetchFailed })

// app/server/presets/PresetFetch.ts
export class PresetFetch extends Context.Service<PresetFetch, {
  readonly fetch: (url: string) => Effect.Effect<typeof PresetFetched.Type, PresetFetchFailed>;
}>()('@llama-webui/app/server/presets/PresetFetch') {
  static readonly layer: Layer.Layer<PresetFetch>;                     // timeout 10 s
  /** Tests: a shorter timeout, and the links allowed (a stub on 127.0.0.1); the layer is `isPresetUrl`, 10 s. */
  static readonly layerWith: (o: {
    readonly timeout: Duration.Input;
    readonly allowed: (url: string) => boolean;
  }) => Layer.Layer<PresetFetch>;
}

// app/src/lib/presets.ts
export const fetchPreset: (url: string) => Promise<typeof PresetFetched.Type>; // throws PresetFetchFailed, RequestInvalid
```

**Rules:**

| Where      | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Links      | Pasted as is, never rewritten: `isPresetUrl` (shared) refuses everything else, a `github.com/…/blob/…` or `gist.github.com` page included. The web refuses the same before any request (the client's `RequestInvalid`).                                                                                                                                                                                                                                                                                                                                               |
| The client | Its own agents (no keep-alive), the proxy of the environment (`proxyEnv`), `LLAMA_WEBUI_TEST_OFFLINE=1` → `offlineClient`. A GET with `Accept: text/plain, */*` and nothing else of the app's: no cookie, no token.                                                                                                                                                                                                                                                                                                                                                   |
| The fetch  | 10 s for everything (redirects and body); 3 redirects at most (301 302 303 307 308, `Location` resolved against the URL, each to an allowed link); a 2xx is read as a stream cut past 262 144 bytes; the bytes are UTF-8 (`TextDecoder` with `fatal`), without a NUL.                                                                                                                                                                                                                                                                                                 |
| Failures   | `PresetFetchFailed`, message `Could not fetch the preset: ` then: `the server answered <status>` · `more than 3 redirects` · `a redirect leads away from raw GitHub and gist links` · `it is longer than 256 KiB` · `it is not a text file` · `no answer in 10 s` · `<host> is unreachable (<cause>)`.                                                                                                                                                                                                                                                                |
| The web    | Import… is a menu: _From a file…_ (Task 8 unchanged), _From a URL…_. The URL dialog: a field (`type="url"`, autofocus, placeholder `https://raw.githubusercontent.com/…`, a line under it: `A raw GitHub or gist link`), **Fetch** (disabled while empty or fetching, Enter with the IME guard), the failure's message under the field (a `RequestInvalid` says its message). A fetch then `sourceOf`: a failure is shown in the URL dialog (`<url> is empty`…); a success closes it and opens the review of Task 8 with the fetched `url` in place of the file name. |

- [ ] **Step 1: Write the failing tests** (`app/server/presets/PresetFetch.test.ts`, live: `layer(…, { excludeTestServices: true })` or `it.live`, an `httpStub` per case, `PresetFetch.layerWith({ timeout: '300 millis' })`)

```ts
// packages/webui-shared/src/presets.test.ts
it.each([
  ['https://raw.githubusercontent.com/o/r/main/p/a.preset', true],
  ['https://gist.githubusercontent.com/u/abc123/raw/def/a.preset', true],
  ['https://gist.githubusercontent.com/u/abc123/raw', true],
  ['http://raw.githubusercontent.com/o/r/main/a.preset', false],
  ['https://github.com/o/r/blob/main/a.preset', false],
  ['https://gist.github.com/u/abc123', false],
  ['https://raw.githubusercontent.com:8443/o/r/main/a.preset', false],
  ['https://user@raw.githubusercontent.com/o/r/main/a.preset', false],
  ['https://raw.githubusercontent.com.evil.example/a.preset', false],
  ['http://192.168.0.5/a.preset', false],
  ['not a url', false],
])('only a raw GitHub or gist link is fetched (#176)', (url, ok) => assert.strictEqual(isPresetUrl(url), ok));

// app/server/presets/PresetFetch.test.ts (allowed: a link on the stub's origin)
it.live('a preset is read with its address, after its redirects (#176)', …);
// stub: /a → 302 Location: /b, /b → 200 'preset "A"\nub = 512\n'; fetch(`${stub.url}/a`) gives
// { url: `${stub.url}/b`, source: 'preset "A"\nub = 512\n' }; the request carried no cookie and no authorization.

it.live('a fetch that cannot give a preset says why (#176)', …);
// each case's message, exactly:
// 404 → 'Could not fetch the preset: the server answered 404'
// /r → /r forever → 'Could not fetch the preset: more than 3 redirects' (and the stub saw 4 requests)
// 302 Location: https://example.com/a (not allowed) → 'Could not fetch the preset: a redirect leads away from raw
//   GitHub and gist links' (and the stub saw 1 request)
// 200 with 300 KiB, written slowly in 16 KiB chunks → 'Could not fetch the preset: it is longer than 256 KiB',
//   answered before the stub finished writing (the stream was cut)
// 200 'preset "A"\u0000' → 'Could not fetch the preset: it is not a text file'; 200 bytes [0xff, 0xfe, 0x41] → same
// a stub that never answers → 'Could not fetch the preset: no answer in 10 s' within the 300 ms timeout
//   (the message names the service's timeout: '10 s' only with the default; with layerWith it names its own)

it.live('a fetch goes through the proxy of the environment, and offline it never leaves (#176)', …);
// with PresetFetch.layer (the real rule): proxiedEnvironment(stub.url), then
// https://raw.githubusercontent.com/o/r/main/a.preset: the stub, as the proxy, gets `CONNECT raw.githubusercontent.com:443`
// and refuses it (403): the message starts 'Could not fetch the preset: raw.githubusercontent.com is unreachable';
// with LLAMA_WEBUI_TEST_OFFLINE=1 (ConfigProvider), the stub sees no request and the message starts the same way.
```

Contract (`cases.ts`): a body without `url`, `url: "https://github.com/o/r/blob/main/a.preset"` and `url: "not a url"`
answer 400 `RequestInvalid`
(the matrix gives the broken bodies); a hand case `POST /api/tuning/presets/fetch (offline)` answers 502
`PresetFetchFailed` as `GET /api/hf/search (offline)` answers its 502.

- [ ] **Step 2: Run** `pnpm exec vitest run app/server/presets/PresetFetch.test.ts packages/webui-shared/src/presets.test.ts`
      — FAIL (`PresetFetch.ts` and `isPresetUrl` missing).
- [ ] **Step 3: Implement** the shared schemas and the error, `PresetFetch` (the redirects followed by hand, as
      `HfClient.follow` does, each to an allowed link), the handler
      (`.handle('fetchOne', ({ payload }) => fetch.fetch(payload.url))`), the layers in `Services` and `ServicesTest`.
- [ ] **Step 4: Run** the same two files — PASS; then
      `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts` and read the golden's diff: the new
      cases, `fetchOne` and its schemas in the OpenAPI document, nothing else.
- [ ] **Step 5: Implement the web**: `fetchPreset`, the menu, `FetchPreset.tsx`; the review of `ImportPreset.tsx`
      takes `{ from: string; source: string }` (the file's name or the URL) so both sources open it.
- [ ] **Step 6: Run** `pnpm lint && pnpm check` — clean; `pnpm exec vitest run --project web --project server` — PASS.
- [ ] **Step 7: Try it** on the instance of Task 7 (7890), with real raw links of this repository's pushed branch
      `feat/custom-presets` (public): a shipped preset's test file imported (comes in, selected), the raw link of a
      missing file shows `the server answered 404` in the URL dialog, a `github.com/…/blob/…` page is refused before
      any request; _From a file…_ still works (the refusal of `flag "--alias"` is the same review, tried in Task 8).
- [ ] **Step 8: Commit** `feat: A preset is imported from a URL after the same review as a file (#176)`

---

### Task 9: Docs

**Files:**

- Create: `site/content/docs/guides/presets.mdx` ("Write your own tuning preset"); modify `site/content/nav.ts`
- Modify: `site/content/docs/tuning.mdx` (Presets: the picker's menu and badges, the editor, what a preset pins and
  sets and who wins, the dialog of its changes, import from a file or a URL, and export), `site/content/docs/sweeps.mdx` (a sweep carries its preset's flags and
  variables; it keeps its ranking when the preset is edited or deleted)
- Modify: `site/content/developers/presets.mdx` (`allowlist`, `renamed`, `marks`, `complete`, `Emits.entries`; "How
  the server and the web app use it" rewritten), `developers/server/tuning.mdx` (`evaluatePreset`, `recommend`,
  `presetSnapshot`, the errors), `developers/server/database.mdx` (`tuning_presets`, migration `0019`),
  `developers/shared.mdx` (`Preset`, `PresetEvaluation`, `PresetContext`, `PresetRef`, `flagsUnder`),
  `developers/frontend.mdx` (the `presets` store, the tree of `features/tuning/presets/`, the editor in "Code
  highlighting"), `developers/contributing/workflow.mdx` (a row for `app/server/presets/**`), `developers/contributing/conventions.mdx` (a row "Requests for a preset URL": `PresetFetch`), `developers/architecture.mdx` (`PresetFetch` in its stage)
- Modify: `site/src/landing/sections/TuningSection.tsx` (the sentence under "Pick a goal" says a preset can be
  written; the five names stay), `CLAUDE.md` ("Packages": the allow-list; "Serveur": nothing new)
- Create: `packages/webui-presets/src/testdata/syntax/guide-*.preset`, one per example of the guide

**The guide's sections:** Start from a copy (Duplicate, the panel, Save); What a preset is made of (the objective,
`pin`, `flag`, `env`, `sweep`, `score`, `when`, `let`); Read this machine (the roots with a table of their fields,
"What a preset reads here", unknown values with `??` and `known`); Lists (`where`, `map`, `sort by`, the builtins;
an operation inside another reads the inner item only, with `first(gpus sort by -totalMib)` as the way round); The
link of a card (its speed is `pcieGenMax`, its lanes `pcieWidth`: an idle card lowers its generation, and a driver
reports the card's own width, not the slot's); Who wins (decision 7, and the dialog of decision 14); The score and what a sweep keeps; Share a
preset (Export, Import from a file or a raw GitHub or gist link, the review, the allow-list as two tables, why `LLAMA_ARG_*` is refused, Duplicate to change
an imported preset freely); Errors and warnings.

- [ ] **Step 1: Write the pages.** Each example of the guide is a file of `testdata/syntax/`, which the package's
      tests compile without an error. The guide has no `<Screenshot>` (decision 12).
- [ ] **Step 2: Run** `pnpm site:build && pnpm --dir site check-links` — green.
- [ ] **Step 3: Run** `pnpm lint && pnpm check && pnpm test` — green;
      `git diff feat/preset-language --stat -- app/server/tuning/parity.golden.json` — empty.
- [ ] **Step 4: Commit** `docs: Custom tuning presets, their editor, their allow-list, and a guide to write one (#176)`

---

## After the tasks (main session)

- Review of the whole branch against this plan and the spec; the five lines of Review Focus tried by hand.
- A throwaway instance (a copy of the demo data directory, a port that is not 7860, 7861 or 8080, the LAN address):
  the verification line of the spec for L3 — duplicate "Agent & RAG", make it dynamic, see the badge and the panel
  change, the estimate follow; a sweep, then the preset deleted, the ranking stays. The sweep needs the GPUs: asked
  of the owner first.
- With the owner's go-ahead: the `tuning` screenshots retaken, a `tuning-preset-editor` shot added to
  `site/scripts/shots.ts` and to the guide.
- Then the report, and the pull request of L3b when the owner asks for it.

## Out of this plan

- L4: the community repository, its index, `CommunityDialog`, the "community" badge, `upstream_*`, publishing — set
  aside by the owner on 2026-12-01 (import from a URL, Task 8b, serves for now).
- Naming the outer item of a list operation (`gpus as g where …`) and tensor overrides by pattern in a preset: both
  to discuss with the owner once L3b is in.
- A profile's own import has no allow-list and no review, and a `LLAMA_ARG_*` variable of a profile bypasses the
  reserved flags: existing behaviour, to open as issues.
