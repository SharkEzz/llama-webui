# Code fields on CodeMirror 6 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the home-made `CodeTextarea` of the four code fields (preset editor, `ArgsEditor`, `EnvEditor`,
`EnvField`) and the `ImportPreset` preview with one CodeMirror 6 editor: errors in place, completion in the editor,
on-demand formatting of a preset that keeps its comments.

**Architecture:** A small in-house `CodeEditor` React component owns one `EditorView` (compartments for what changes,
a controlled `value`). Each field brings an extension built from **pure functions** that return plain ranges,
diagnostics and completions (testable in node), converted to CodeMirror objects in thin adapters. The preset language
keeps its lexer (`marks`, `complete`); a new `formatSource` in `@llama-webui/presets` formats line by line and keeps
comments.

**Tech Stack:** `@codemirror/state` 6.7, `@codemirror/view` 6.44, `@codemirror/commands` 6.11,
`@codemirror/autocomplete` 6.20, `@codemirror/lint` 6.9 (app dependencies, not in the `catalog:`: only `app/` names
them); React 19 + React Compiler; Vitest (node).

**Spec:** `docs/superpowers/specs/2026-12-01-code-editor-design.md`

## Global Constraints

- Branch `feat/code-editor` (from `feat/custom-presets`); commits in English, tests of the #189 fix end with `(#189)`,
  others touching this work with `(#176)` only when they belong to the preset language.
- No `codemirror` meta-package, no `@codemirror/language` unless a step proves it needed, no `@uiw/*`, no Monaco.
- Colours only from `@llama-webui/theme` variables (`var(--tone-blue)`, `var(--destructive)`, `var(--warning)`,
  `var(--well)`, `var(--muted-foreground)`, `var(--primary)`…), light and dark from the same rules.
- Keys in every completing field: Tab accepts the selected option, or the first when none is selected; arrows move;
  Enter accepts only after an arrow was used (`selectOnOpen: false`), else it is a new line; Escape closes the list and
  stops propagation (a surrounding Sheet stays open); `indentWithTab` off.
- The editor's document is the value byte for byte: `EditorState.lineSeparator.of('\n')` (a `\r` stays a character),
  positions are UTF-16 offsets as the preset parser counts them (BOM = one character, see `offsetOf`).
- No component test (web Vitest runs in `node`): pure functions are tested; the editor is checked by hand at
  http://192.168.0.20:7860 (never localhost), light and dark.
- `pnpm lint`, `pnpm check`, `pnpm test` green before each commit that closes a task; zero oxlint warning; no
  `react-hooks/…` directive.
- Docs of each change in the same task (`site/content/…`, table in `developers/contributing/workflow.mdx`).

## Review Focus

1. **Typing right after accepting a completion (#189)** — the accepted text and the cursor are one transaction; the
   next keys land after the inserted word. Pinned by the `apply` tests of Task 4 and Task 5 (one `TransactionSpec`
   with `changes` and `selection`), and by the hand trial in Task 4.
2. **Diagnostics older than the document** (the server's evaluation, or Save's refusal, arrives after more typing) —
   no `RangeError`, ranges clamped to the document. Pinned in Task 2 (`toCmDiagnostics` clamps).
3. **Sources with `\r\n`, a BOM, tabs** (an imported file) — the editor round-trips them byte for byte and the
   underline sits under the right characters. Pinned in Task 2 (`EditorState` round trip) and Task 5 (diagnostic of a
   CRLF + BOM source lands on the right offset).
4. **Value replaced from outside while focused** (Duplicate opens the copy, `EnvField`'s draft after a commit, Format)
   — no echo `onChange`, selection clamped, undo still works. Pinned in Task 2 (`externalUpdate`).
5. **Escape inside the preset Sheet** — with the list open it closes only the list; without it, the Sheet's own
   Escape runs (`leave()`, the discard confirm). Hand check in Task 5.

---

### Task 1: `formatSource`, a formatter that keeps comments

**Files:**

- Modify: `packages/webui-presets/src/format.ts`, `packages/webui-presets/src/index.ts` (export)
- Test: `packages/webui-presets/src/format.test.ts`
- Docs: `site/content/developers/presets.mdx` (formatting section)

**Interfaces:**

- Produces: `formatSource(source: string): string` exported from `@llama-webui/presets`.

Rules (from the spec): line by line on `linesOf(source)` (BOM not part of line 1, dropped from the output); a line that
parses alone (`parse(line)` gives one statement, no diagnostic) is printed by the existing `statement()`; its trailing
comment (start from `scanLine(...).comment`, so a `#` inside a string is not a comment) is kept after one space,
text after `#` unchanged except trailing spaces; a comment-only line is kept with its indentation removed; a line that
does not parse is kept as written (trailing spaces removed); runs of blank lines become one, none at the start or the
end; exactly one final `\n`; `\r` at line ends removed.

- [ ] **Step 1: Write the failing tests** in `format.test.ts`, `describe('formatSource')`:
  - `'keeps comments, full-line and trailing, and a # inside a string (#176)'`:
    `formatSource('# head\nub   =  512 # big\nflag "-a#b"=1\n')` → `'# head\nub = 512 # big\nflag "-a#b" = 1\n'`
  - `'collapses blank lines and ends with one newline (#176)'`: `formatSource('\n\nub = 1\n\n\n\nscore = tg')` →
    `'ub = 1\n\nscore = tg\n'`
  - `'keeps a line that does not read as written (#176)'`: `formatSource('ub = if then  \nscore=tg\n')` →
    `'ub = if then\nscore = tg\n'`
  - `'drops a BOM and carriage returns (#176)'`: `formatSource('﻿ub = 1\r\nscore = tg\r\n')` →
    `'ub = 1\nscore = tg\n'`
  - `'is idempotent and keeps the program, on every syntax program (#176)'`: for each source of `SYNTAX`
    (`./testing/sources.ts`): `formatSource(formatSource(s)) === formatSource(s)` and
    `withoutSpans(parse(formatSource(s)).program)` deep-equals `withoutSpans(parse(s).program)`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/webui-presets/src/format.test.ts` — Expected: FAIL
      (`formatSource` not exported).
- [ ] **Step 3: Implement `formatSource(source: string): string`** in `format.ts` (Effect `Array`/`String` helpers as
      the file does), export it from `index.ts`.
- [ ] **Step 4: Run** the same command — Expected: PASS. Then `pnpm exec vitest run packages/webui-presets`.
- [ ] **Step 5: Docs** — in `developers/presets.mdx`, a short paragraph: `format` prints a program (comments lost),
      `formatSource` formats a source line by line and keeps comments and blank lines (what the editor's Format runs).
- [ ] **Step 6: Commit** `feat: formatSource formats a preset's source and keeps its comments (#176)`.

### Task 2: CodeMirror dependencies and the editor's pure core

**Files:**

- Modify: `app/package.json`, `pnpm-lock.yaml` (`pnpm --filter @llama-webui/app add @codemirror/state
  @codemirror/view @codemirror/commands @codemirror/autocomplete @codemirror/lint`, caret ranges)
- Create: `app/src/components/code/sync.ts`, `app/src/components/code/lint.ts`, `app/src/components/code/ranges.ts`
- Test: `app/src/components/code/sync.test.ts`, `app/src/components/code/lint.test.ts`

**Interfaces:**

- Produces:
  - `ranges.ts`: `type Tone = 'keyword' | 'target' | 'string' | 'number' | 'builtin' | 'root' | 'comment' | 'flag' |
    'refused' | 'unknown' | 'value' | 'envKey' | 'envEq' | 'envBad'`; `interface ToneRange { readonly from: number;
    readonly to: number; readonly tone: Tone }`; `interface CodeDiagnostic { readonly from: number; readonly to:
    number; readonly severity: 'error' | 'warning'; readonly message: string }`.
  - `sync.ts`: `LINE_SEPARATOR` (the `EditorState.lineSeparator.of('\n')` extension);
    `externalUpdate(state: EditorState, value: string): TransactionSpec | null` — null when `value` equals the
    document; else the smallest change (common prefix and suffix kept) with the main selection mapped through it,
    annotated `Transaction.addToHistory.of(false)` and an exported `External` annotation so the editor does not call
    `onChange` for it.
  - `lint.ts`: `toCmDiagnostics(diagnostics: ReadonlyArray<CodeDiagnostic>, length: number): Diagnostic[]` (from
    `@codemirror/lint`): `from`/`to` clamped to `[0, length]`, `to >= from`, order kept; and
    `presetToCode(source: string, d: ReadonlyArray<Diagnostic /* @llama-webui/shared */>): CodeDiagnostic[]` using
    `offsetOf` from `app/src/features/tuning/presets/editor.ts` with `to = from + max(length, 1)` capped at the
    source length (the rule of `highlightPreset` today).

- [ ] **Step 1: Write the failing tests.**
  - `sync.test.ts`: `'the document keeps \\r\\n, a BOM and tabs byte for byte'` —
    `EditorState.create({ doc: s, extensions: [LINE_SEPARATOR] }).doc.toString() === s` for
    `'﻿a\r\nb\tc\n'`; `'an outside value is one small change that keeps the cursor'` — state `'let a = 1\nub =
    2'` with cursor at 3, `externalUpdate(state, 'let a = 1\nub = 3')` applied: document equals the new value, cursor
    still 3, the change touches only offset 15–16, transaction carries `External`; `'no update for the same value'`
    → `null`; `'a shorter value clamps the cursor'` — cursor at end of `'abcdef'`, value `'ab'` → cursor 2.
  - `lint.test.ts`: `'diagnostics past the end are clamped, never thrown (#176)'` —
    `toCmDiagnostics([{ from: 8, to: 20, severity: 'error', message: 'x' }], 10)` gives `from 8, to 10`;
    `{ from: 30, to: 40 }` gives `from 10, to 10`; `'a preset diagnostic covers at least one character'` —
    `presetToCode('ub = foo\n', [{ line: 1, column: 6, length: 0, severity: 'error', message: 'm' }])` →
    `[{ from: 5, to: 6, … }]`; `'after a BOM and \\r\\n the offset is the parser's'` —
    `presetToCode('﻿a = 1\r\nub = x', [{ line: 2, column: 6, length: 1, … }])` → `from 13, to 14`.
- [ ] **Step 2: Run** `pnpm exec vitest run app/src/components/code` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `ranges.ts`, `sync.ts`, `lint.ts` with the signatures above.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat: CodeMirror packages and the code editor's pure core (value sync, diagnostics)`.

### Task 3: `CodeEditor` and the environment fields on it

**Files:**

- Create: `app/src/components/code/CodeEditor.tsx`, `app/src/components/code/theme.ts`,
  `app/src/components/code/tones.ts`, `app/src/components/code/keys.ts`, `app/src/components/args/envCode.ts`
- Modify: `app/src/components/args/EnvEditor.tsx`, `app/src/features/settings/fields.tsx` (`EnvField`), callers'
  labels (`ProfileForm.tsx` `pf-env`, `BenchForm.tsx` `bench-env`, `ModelCard.tsx` `tuning-env`, Settings)
- Remove: `highlightEnv` from `app/src/components/args/highlight.tsx`
- Test: `app/src/components/args/envCode.test.ts`
- Docs: `site/content/developers/frontend.mdx` (the code editor component)

**Interfaces:**

- Consumes: Task 2 (`ToneRange`, `CodeDiagnostic`, `LINE_SEPARATOR`, `externalUpdate`, `External`,
  `toCmDiagnostics`).
- Produces:
  - `CodeEditor` props: `value: string`, `onChange: (value: string) => void`, `extensions?: Extension` (memoised by
    the caller or built from stable inputs; reconfigured through a compartment when it changes), `diagnostics?:
    ReadonlyArray<CodeDiagnostic>` (pushed with `setDiagnostics` when they change), `readOnly?: boolean`, `rows?:
    number`, `fixed?: boolean`, `gutter?: boolean` (line numbers + `lintGutter`), `placeholder?: string`, `id?:
    string`, `'aria-label'?`, `'aria-labelledby'?`, `'aria-describedby'?`, `'aria-invalid'?: boolean`, `onBlur?`,
    `onFocus?`, `onCursor?: (head: number) => void`, `ref?: Ref<CodeEditorHandle>`;
    `interface CodeEditorHandle { focus(): void; select(from: number, to: number): void; view(): EditorView | null }`.
  - `tones.ts`: `toneDecorations(ranges: ReadonlyArray<ToneRange>): DecorationSet` and
    `toneField(compute: (text: string) => ReadonlyArray<ToneRange>): Extension` (recomputed on doc change).
  - `keys.ts`: `completionKeys: Extension` (the Global Constraints' keys, `Prec.highest`), `autocompletion` config
    shared by fields (`selectOnOpen: false`, `activateOnTyping: true`, `icons: false`).
  - `envCode.ts`: `envRanges(text: string): ToneRange[]` (rules of today's `highlightEnv`: key `envKey`, `=`
    `envEq`, malformed line `envBad`) and `envDiagnostics(text: string): CodeDiagnostic[]` (one error per malformed
    line over the line, messages as `parseEnv`'s: `expected KEY=value`, `invalid variable name “K”`, without the
    `line N:` prefix).

`CodeEditor` decisions: the wrapper `div` carries today's box (`BOX` classes of `CodeTextarea`: border, `bg-well`,
`inset-shadow-well`, `font-mono text-xs leading-5`, focus ring via `focus-within`, `aria-invalid` ring via a data
attribute); `rows` → height `rows × 1.25rem` + padding, `fixed` = that fixed height with scroll, else `min-h-16` and
growth; `EditorView.lineWrapping`; content attributes (`id`, `aria-*`) through a compartment; `history()`,
`defaultKeymap`, `historyKeymap`, `closeBrackets()`; `placeholder()` from `@codemirror/view`; the view is created in
an effect on mount and destroyed on unmount; an `updateListener` calls `onChange` for doc changes without `External`
and `onCursor` on selection changes; a `value` that differs from the document dispatches `externalUpdate`.
`theme.ts`: `EditorView.theme` with the theme variables for the selection (`var(--primary)` at 30 %), cursor
(`var(--foreground)`), tooltips and the completion list (today's glass surface: border, `shadow-surface`), lint
ranges (`text-decoration: underline wavy var(--destructive)` / `var(--warning)`, no background image), gutter
(muted).

- [ ] **Step 1: Write the failing tests** in `envCode.test.ts`: `'keys, equals and values are toned; a malformed line
  is one range'` — `envRanges('A=1\nbad\n')` → `[{0,1,envKey},{1,2,envEq},{4,7,envBad}]` (values plain);
      `'each malformed line is an error over that line'` — `envDiagnostics('A=1\nbad\n1X=2')` → errors at `4–7`
      (`expected KEY=value`) and `8–12` (`invalid variable name “1X”`).
- [ ] **Step 2: Run** `pnpm exec vitest run app/src/components/args` — Expected: FAIL.
- [ ] **Step 3: Implement** `envCode.ts`, then `tones.ts`, `theme.ts`, `keys.ts`, `CodeEditor.tsx`.
- [ ] **Step 4: Move** `EnvEditor` and `EnvField` onto `CodeEditor` (`toneField(envRanges)`,
      `diagnostics={envDiagnostics(value)}`, no gutter); `EnvField` keeps its commit on blur. Every caller's `<Label
  htmlFor=…>` gets `id={`${fieldId}-label`}` and the field `aria-labelledby` it (a `contenteditable` is not
      labelable); `Label`'s click focuses the editor through the handle where it did before. Delete `highlightEnv`.
- [ ] **Step 5: Run** `pnpm exec vitest run app/src/components` then `pnpm lint && pnpm check` — Expected: PASS, no
      `effect(` line, no warning.
- [ ] **Step 6: Hand check** (`pnpm dev`, http://192.168.0.20:7860, light and dark): Profiles, Bench, Tuning and
      Settings env fields — colours, wavy error with tooltip on hover, `fixed` heights unchanged, Settings commits on
      blur, Ctrl+Z, a label click focuses the field, VoiceOver/Orca reads the label.
- [ ] **Step 7: Docs** — `developers/frontend.mdx`: the `CodeEditor` component (`components/code/`), pure ranges and
      diagnostics per field, CodeMirror loaded with the pages that have a code field.
- [ ] **Step 8: Commit** `feat: CodeEditor on CodeMirror 6, and the environment fields on it`.

### Task 4: `ArgsEditor` on `CodeEditor` (#189)

**Files:**

- Create: `app/src/components/args/argsCode.ts`
- Modify: `app/src/components/args/ArgsEditor.tsx`, label ids in `ProfileForm.tsx`, `BenchForm.tsx`, `ModelCard.tsx`
- Remove: `highlightArgs` and `highlight.tsx` (empty after Task 3), cmdk and the `copyListIds` code in `ArgsEditor`
- Test: `app/src/components/args/argsCode.test.ts`
- Site: `site/src/landing/sections/ArgsEditorDemo.tsx`, `site/scripts/shots.ts` (`profiles` shot)
- Docs: `site/content/docs/profiles.mdx` (keys, help on hover, Shift+Alt+F) if it describes the field

**Interfaces:**

- Consumes: Tasks 2–3 (`CodeEditor`, `toneField`, `completionKeys`, `CodeDiagnostic`).
- Produces (`argsCode.ts`, all pure; `catalog: FlagCatalog | null`, `issue: (arg: string) => Option<string>`):
  - `argTokens(text: string): { text: string; from: number; to: number }[]` (whitespace-separated, as today).
  - `argsRanges(text, { catalog, refused: (arg) => boolean }): ToneRange[]` — flag name `flag` / `refused` /
    `unknown` (catalog given and `flagOf` undefined), `=value` part and other words `value`, quoted words `string`.
  - `argsDiagnostics(text, { catalog, issue }): CodeDiagnostic[]` — refused flag: error over the token, message of
    `issue`; unknown flag (catalog given, not refused): warning `Unknown to this llama-server`; `parseArgs` error:
    error from the first quote left open to the end (whole text if none found), message `Could not parse: <error>`.
  - `argsCompletion(text, pos, catalog): { from: number; to: number; options: { label: string; detail: string;
    info: string }[] } | null` — word from `wordAt`, `flagSuggestions(catalog, word)`; `detail` = `flag.value`,
    `info` = `flag.help` without `(env: …)`; null without catalog or suggestions.
  - `acceptFlag(text, from, to, name): { changes: { from: number; to: number; insert: string }; cursor: number }` —
    today's rule: `name + ' '`, one leading space of the rest dropped.
  - `flagHelpAt(text, pos, catalog): { from: number; to: number; text: string } | null` — the flag token under
    `pos` (or, on a value, none: hover is on flags only), `text` = `describeFlag(flag)`.

- [ ] **Step 1: Write the failing tests** (`argsCode.test.ts`, catalog from `catalogFrom` on a few flags such as
      `-c/--ctx-size N`, `-fa/--flash-attn [on|off|auto]`, `--port`):
  - `'known, refused and unknown flags and quoted values are toned'` on `'-c 8 --port 1 --nope "a b"'`.
  - `'a refused flag is an error with its message, an unknown one a warning'` (`--port` refused by
    `reservedFlagMessage`, `--nope` warning `Unknown to this llama-server`).
  - `'an open quote is an error to the end'` — `'-c "8'` → error `from 3` to `5`, message starting
    `Could not parse:`.
  - `'accepting a flag is one change and the cursor after its space (#189)'` — `acceptFlag('-c 8 --fl x', 5, 9,
    '--flash-attn')` → `changes { from: 5, to: 10, insert: '--flash-attn ' }` (the space that followed is replaced,
    never doubled), `cursor 18`; `acceptFlag('--fl', 0, 4, '--flash-attn')` → `changes { from: 0, to: 4, insert:
    '--flash-attn ' }`, `cursor 13`.
  - `'completion lists the matching flags with their value and help'` — `argsCompletion('--fl', 4, catalog)` has
    `--flash-attn`, `detail '[on|off|auto]'`; `null` for `catalog = null`.
  - `'help on hover is for the flag under the pointer'` — `flagHelpAt('-c 8', 1, catalog)` → `from 0, to 2`;
    `flagHelpAt('-c 8', 3, catalog)` → `null`.
- [ ] **Step 2: Run** `pnpm exec vitest run app/src/components/args` — Expected: FAIL.
- [ ] **Step 3: Implement** `argsCode.ts`.
- [ ] **Step 4: Move `ArgsEditor` onto `CodeEditor`:** extension = `toneField(argsRanges)`, `autocompletion` with
      an `override` source from `argsCompletion` (`filter: false`, option `apply` dispatching `acceptFlag`'s changes and
      `selection: { anchor: cursor }` in **one** transaction), `info` shown in CodeMirror's info panel, `hoverTooltip`
      from `flagHelpAt`, `keymap` `Shift-Alt-f` → when `parseArgs` succeeds, replace the document with
      `formatArgs(parsed)`; `diagnostics={argsDiagnostics(...)}`; `onCursor` feeds the help line under the field (kept,
      as the summary texts); no gutter. `catalog={false}`: no completion, no hover, no unknown warning. Same props as
      today for the callers (plus the label id).
- [ ] **Step 5: Run** `pnpm exec vitest run app/src/components` and `pnpm lint && pnpm check` — Expected: PASS.
- [ ] **Step 6: Hand check:** Profiles, Bench (server and bench fields), Tuning: completion by Tab, by arrows+Enter,
      by mouse; Enter alone is a new line; accept then type at once at full speed (`--fl` Tab `on`, ten times: never
      `on` before the flag) (#189); hover help; info panel; refused and unknown flags underlined with tooltips;
      Shift+Alt+F one flag per line; light and dark.
- [ ] **Step 7: Site** — `ArgsEditorDemo.tsx`: the suggestion list drawn as a small box at the cursor (flag and
      value placeholder per row, the help in a side panel for the active row), comment pointing at
      `app/src/components/args/argsCode.ts`; `shots.ts` `profiles.prepare`: focus `.cm-content` of the field whose text
      includes `--spec-type`, move to its end (`Control+End`), type `\n--f`, wait for `.cm-tooltip-autocomplete`. Ask the
      owner before retaking the `profiles` shot (demo instance on 7861, see CLAUDE.md › captures).
- [ ] **Step 8: Docs** — `docs/profiles.mdx` (and `docs/tuning.mdx`/`docs/benchmark.mdx` where the args field is
      described): keys, help on hover, Shift+Alt+F.
- [ ] **Step 9: Commit** `fix: ArgsEditor on the code editor: a completion and its cursor are one change (#189)`.

### Task 5: The preset editor and the import preview on `CodeEditor`

**Files:**

- Create: `app/src/features/tuning/presets/presetCode.ts`
- Modify: `app/src/features/tuning/presets/PresetCode.tsx`, `PresetEditor.tsx`, `ImportPreset.tsx`, `editor.ts`
  (keep `accept`, `offsetOf`)
- Remove: `highlight.tsx`, `highlight.test.ts` (replaced), `app/src/components/CodeTextarea.tsx`
- Test: `app/src/features/tuning/presets/presetCode.test.ts`, `editor.test.ts` (existing)
- Docs: `site/content/docs/guides/presets.mdx`, `site/content/docs/tuning.mdx`

**Interfaces:**

- Consumes: Tasks 1–3 (`formatSource`, `CodeEditor`, `CodeEditorHandle`, `toneField`, `completionKeys`,
  `presetToCode`), `accept` and `offsetOf` from `editor.ts`, `complete`, `marks` from `@llama-webui/presets`.
- Produces (`presetCode.ts`, pure):
  - `presetRanges(source: string): ToneRange[]` — one range per `marks(source)` mark, `tone = mark.kind`.
  - `presetCompletion(source: string, pos: number): { from: number; to: number; options: { label: string; detail:
    string }[] } | null` — today's opening rule: null unless a word is typed or the previous character is `.`, and
    null when the only item equals the typed word.
  - `formatEdit(source: string, cursor: number): { changes: { from: 0; to: number; insert: string }; cursor: number
    } | null` — null when `formatSource(source) === source`; the cursor goes to the start of the line holding the same
    statement (formatting only removes blank lines, so the k-th non-blank line stays the k-th; a cursor on a blank
    line goes to the next non-blank one, or the end).

- [ ] **Step 1: Write the failing tests** (`presetCode.test.ts`):
  - `'every mark is a range of its kind, on every syntax program (#176)'` — for each `testdata/syntax/*.preset`
    (same `import.meta.glob` as today's `highlight.test.ts`): ranges equal `marks(source)` mapped, none overlapping.
  - `'the list opens on a typed word or after a dot, not on the only matching word (#176)'` — `presetCompletion('le',
    2)` has `let`; `presetCompletion('let a = gpus.', 13)` non-null; `presetCompletion('ub = 1 ', 7)` null;
    `presetCompletion('let', 3)` null.
  - `'formatting is one change and keeps the cursor's line (#176)'` — `formatEdit('ub=1\n\n\nscore=tg', 10)` →
    insert `'ub = 1\n\nscore = tg\n'`, cursor `8` (start of `score = tg`); `formatEdit('ub = 1\n', 0)` → null.
  - `'an underline after a BOM and \\r\\n sits on the faulty word (#176)'` — `presetToCode(src,
    compile(src).diagnostics)` on `'﻿ub = 1\r\nscore = foo\r\n'`: `src.slice(from, to) === 'foo'`.
- [ ] **Step 2: Run** `pnpm exec vitest run app/src/features/tuning/presets` — Expected: FAIL.
- [ ] **Step 3: Implement** `presetCode.ts`.
- [ ] **Step 4: Rewrite `PresetCode`** as `CodeEditor` + `toneField(presetRanges)` + `autocompletion` override from
      `presetCompletion` (option `apply` → `accept({ source, completion, label })` as one transaction with the
      selection), `diagnostics={presetToCode(value, diagnostics)}`, `gutter`, `readOnly`, keymap `Shift-Alt-f` →
      `formatEdit` (not when read-only). Its `ref` becomes `Ref<CodeEditorHandle>`. Delete the caret marker,
      `placeList`, `copyListIds`, cmdk.
- [ ] **Step 5: `PresetEditor`** — `goTo` uses `code.current?.select(at, at + max(d.length, 0))` and `focus()`; a
      `Format` button (`variant="outline" size="sm"`, title `Format (Shift+Alt+F)`) above the diagnostics list, hidden
      for a shipped preset, disabled when `formatSource(draft) === draft`, applying `formatEdit` through the handle's
      view (undoable). `ImportPreset` — the reviewed source in a read-only `CodeEditor` (`fixed`, `rows={14}`, gutter,
      diagnostics = the review's errors); its error list stays.
- [ ] **Step 6: Delete** `CodeTextarea.tsx`, `presets/highlight.tsx`, `presets/highlight.test.ts`; `grep -rn
  "CodeTextarea\|highlightPreset\|highlightArgs\|highlightEnv" app site` — Expected: no match.
- [ ] **Step 7: Run** `pnpm lint && pnpm check && pnpm test` — Expected: all green.
- [ ] **Step 8: Hand check** (Tuning → a preset → Edit, light and dark): typing, completion (Tab, arrows+Enter,
      mouse, after a dot), fast typing after a completion, gutter marker + tooltip on hover and with the cursor in the
      error, list click selects the error, Format then Ctrl+Z, shipped preset read-only (no list, no Format), Escape with
      the list open closes only the list and without it opens the discard confirm on a changed draft (Review Focus 5),
      Import → From a file with a CRLF file: preview underline on the right word.
- [ ] **Step 9: Docs** — `docs/guides/presets.mdx` (errors in place, Format and Shift+Alt+F, comments kept) and
      `docs/tuning.mdx` (the editor). Tuning screenshots: only if the owner asks (memory: batch retakes).
- [ ] **Step 10: Commit** `feat: The preset editor on the code editor: errors in place and Format (#176)`.

### Final verification

- [ ] `pnpm lint`, `pnpm check` (`pnpm check 2>&1 | grep -c 'effect('` → 0), `pnpm test` — all green.
- [ ] `pnpm profiling wire --base feat/custom-presets --name code-editor` — note each page's JS growth (Profiles,
      Bench, Tuning, Settings) for the PR description; `wire` expected red, not required.
- [ ] `pnpm --dir site check-links` after `pnpm site:build`.
- [ ] Ask the owner about the `profiles` screenshot retake (Task 4 Step 7) and whether to open the PR (stacked on
      #186).
