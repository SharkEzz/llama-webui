# Preset language service P1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the preset editor, Ctrl+Space opens the completion list anywhere, hovering a word shows its type and doc
(and a flag's help), the problems list under the code goes, and the header links to the guide.

**Architecture:** The language service is pure functions of `@llama-webui/presets` (`hoverAt`, docs, completion items
with docs), on types the checker exposes from `compile`. The app turns them into CodeMirror extensions
(`presetLanguage.ts`) through pure adapters (`presetCode.ts`), adding llama-server's flag help from `useFlags()`.

**Tech Stack:** TypeScript 7, Effect (`Option`, `Array`, `Record`) in the package, React 19, CodeMirror 6
(`@codemirror/view` `hoverTooltip`, `@codemirror/autocomplete`), Vitest (projects `presets` and `web`).

**Spec:** `docs/superpowers/specs/2026-12-01-preset-language-service-design.md` (sections "P1" and "Decisions").

## Global Constraints

- Branch `feat/preset-hover`, created from `feat/code-editor` at the spec's commit; PR stacked on #190 (base
  `feat/code-editor`). Then move `feat/code-editor` back to `origin/feat/code-editor` (the spec commit is unpushed
  there): `git branch -f feat/code-editor origin/feat/code-editor` from the new branch.
- UI text, doc sentences, comments, test names, commits and PR in English; numbers through `app/src/lib/format.ts`.
- Test names of this work end with `(#192)` once the issue exists: open a GitHub issue "Preset editor: completion on
  demand, hover, values on this machine" (label `backlog` off, add to Project #8 with `gh project item-add`) and use its
  number; `#192` below stands for it.
- `@llama-webui/presets` stays pure and synchronous, imports only `effect` and `@llama-webui/shared`, no `node:*`
  outside tests, relative imports with `.ts`.
- No sort rules: keep object keys and JSX attributes in a readable order, not alphabetical.
- The completion keys: Ctrl+Space (CodeMirror's default) **and Alt+I on every platform**. Ctrl+Space never reaches the
  page where the system takes it (macOS input source switch, ibus/fcitx on Linux); CodeMirror binds Alt+I (and Alt+`)
  on macOS only. Alt+I is free in Chrome and Firefox (their menus are Alt+F, Alt+E…). Both keys are shown in the editor
  and in the guide.
- Completion stays synchronous; nothing new runs per keystroke; hover work runs on hover.
- Hover is on in read-only fields (shipped preset, import preview); completion and Format stay off there.
- The import preview keeps its "Errors" part.
- Before the PR: `pnpm lint`, `pnpm check` (0 `effect(` lines), `pnpm test` green.

## Review Focus

- Hover with a BOM, tabs or `\r\n` in the source: the range must sit on the word (offsets through `linesOf`). Test in
  Task 3.
- Hover on a draft with a syntax or type error: no throw, a doc alone or nothing for an untyped node. Test in Task 3.
- Hover inside a comment or a string (`description "count"`, `# gpus`): nothing. Test in Task 3.
- Ctrl+Space inside a string or a comment: still no list. Test in Task 4.
- A shipped (read-only) preset: hover works, Ctrl+Space, Alt+I and Format do nothing. Checked by hand in Task 6.

---

### Task 1: The checker exposes its types

**Files:**

- Modify: `packages/webui-presets/src/checker.ts` (`Compiled`, `compile`)
- Test: `packages/webui-presets/src/checker.test.ts`

**Interfaces:**

- Produces: `Compiled.types: ReadonlyMap<Expr, Type>` (every expression the checker typed: `State.annotations`, type
  only) and `Compiled.letTypes: ReadonlyMap<string, Type>` (each `let` whose expression typed: `LetEntry.annotation`).

- [ ] **Step 1: Write the failing tests** in `checker.test.ts`, `describe('compile types')`:
  - `'every typed expression has its type, a let its type (#192)'`: compile
    `'preset "x"\nlet n = count(gpus)\nub = n * 2\n'`; the `Let`'s expr and the `Score`-less `ub` expr (find them in
    `program.statements`) have `{ _tag: 'Number' }`; `letTypes.get('n')` is `{ _tag: 'Number' }`.
  - `'an expression after an error has no type (#192)'`: compile `'preset "x"\nub = "a" * 2\n'`; the `Binary` node has
    no entry in `types`; `letTypes` is empty.
- [ ] **Step 2:** `pnpm exec vitest run packages/webui-presets/src/checker.test.ts -t '#192'` → FAIL (`types` undefined).
- [ ] **Step 3:** Add both fields to `Compiled` (doc comments) and fill them in `compile` from `s.annotations`
      (`Map` of `a.type`) and `s.lets` (entries whose `annotation` is not null).
- [ ] **Step 4:** Same command → PASS; `pnpm exec vitest run --project presets` → PASS.
- [ ] **Step 5:** Commit `feat: compile exposes the type of each expression and let (#192)`.

### Task 2: Docs of the language's names

**Files:**

- Create: `packages/webui-presets/src/docs.ts`, `packages/webui-presets/src/docs.test.ts`
- Modify: `packages/webui-presets/src/ast.ts` (move `STATEMENTS` from `complete.ts` as `STATEMENT_WORDS`),
  `packages/webui-presets/src/signatures.ts` (`doc` on `Signature`), `packages/webui-presets/src/complete.ts`,
  `packages/webui-presets/src/index.ts`

**Interfaces:**

- Produces:
  - `ast.ts`: `export const STATEMENT_WORDS = ['preset', 'description', 'let', 'pin', 'flag', 'env', 'sweep', 'score'] as const;`
    and `export type StatementWord = (typeof STATEMENT_WORDS)[number];`
  - `signatures.ts`: `Signature.doc: string` (required: a builtin without one does not type-check).
  - `docs.ts`: `STATEMENT_DOCS: Readonly<Record<StatementWord, string>>`, `OBJECTIVE_DOCS:
    Readonly<Record<ObjectiveName, string>>`, `ROOT_DOCS: Readonly<Record<string, string>>` (keys = `ROOT_STAGES`'s).
  - Moved from `complete.ts` to `docs.ts` and exported: `shown(t: Type): string` and
    `signatureText(name: string, sig: Signature): string` (unchanged behaviour; `complete.ts` imports them).
  - `index.ts` exports `STATEMENT_WORDS`, `STATEMENT_DOCS`, `OBJECTIVE_DOCS`, `ROOT_DOCS`, `SIGNATURES`.

- [ ] **Step 1: Write the failing test** `docs.test.ts`:
  - `'every root has a doc, and only the roots (#192)'`: `Object.keys(ROOT_DOCS).toSorted()` deep-equals
    `Object.keys(ROOT_STAGES).toSorted()`.
  - `'every doc is one sentence (#192)'`: for every value of `STATEMENT_DOCS`, `OBJECTIVE_DOCS`, `ROOT_DOCS` and every
    `SIGNATURES[k].doc`: matches `/^[A-Z`].*\.$/s`, no `\n`, at most 200 characters.
- [ ] **Step 2:** `pnpm exec vitest run packages/webui-presets/src/docs.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Write the sentences. Sources: builtins from the table of `site/content/docs/guides/presets.mdx`
      ("Builtin | Gives"), roots from its "Name | What it holds" table (`gpus`, `devices`, `cpu`, `ram`, `model`,
      `software`, `estimate`) and, for `pp`, `tg`, `ctx`, `vramPeakMib`, `draftAcceptPct`, from "The score and what a sweep
      keeps"; statements and objectives from "What a preset is made of" and `site/content/developers/presets.mdx`
      "Statements". Example shapes: `clamp`: "`x` held between `lo` and `hi`.", `gpus`: "The dedicated cards the estimator
      places the model on, in llama.cpp's order.", `pin`: "Sets a parameter of the run before the estimate; the user's own
      pins win."
- [ ] **Step 4:** `pnpm exec vitest run --project presets` → PASS (complete tests unchanged); `pnpm check` → no error.
- [ ] **Step 5:** Commit `feat: a doc for each statement, objective, root and builtin of the preset language (#192)`.

### Task 3: `hoverAt`

**Files:**

- Create: `packages/webui-presets/src/hover.ts`, `packages/webui-presets/src/hover.test.ts`
- Modify: `packages/webui-presets/src/index.ts`

**Interfaces:**

- Consumes: `Compiled.types`, `Compiled.letTypes` (Task 1); docs, `shown`, `signatureText` (Task 2); `linesOf`
  (`marks.ts`); `FIELD_TARGETS`, `OBJECTIVE_TARGETS` (`targets.ts`); `fieldFlag` (`@llama-webui/shared`); `formatExpr`.
- Produces:

```ts
export interface HoverInfo {
  /** Offsets in the source (UTF-16, a BOM counted), `to` excluded. */
  readonly from: number;
  readonly to: number;
  /** One line in code style. */
  readonly title: string;
  readonly doc: Option.Option<string>;
  /** A flag of llama-server whose help the app adds (`-ot`, `--jinja`). */
  readonly flag: Option.Option<string>;
}
export const hoverAt: (compiled: Compiled, offset: number) => Option.Option<HoverInfo>;
```

What each place gives (title / doc / flag), the first rule that matches wins:

| Place under the offset                                                                                               | title                                       | doc                                                      | flag               |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- | ------------------ |
| First word of a statement (not an objective)                                                                         | the word                                    | `STATEMENT_DOCS`                                         | none               |
| An objective's name (first word of `Objective`)                                                                      | `ctxTarget: number or unlimited`            | `OBJECTIVE_DOCS`                                         | none               |
| `fieldSpan` of `pin`/`sweep`                                                                                         | `ot: list of strings` (`FIELD_TARGETS`)     | none                                                     | `fieldFlag(field)` |
| `nameSpan` of `flag`                                                                                                 | `flag "--jinja"`                            | none                                                     | the name           |
| `nameSpan` of `env`                                                                                                  | `env "NAME"`                                | none                                                     | none               |
| `nameSpan` of `let` (binding)                                                                                        | `let name: <letTypes>` (`let name` untyped) | `= <formatExpr(expr)>`                                   | none               |
| A `Call`'s callee (first `callee.length` chars of its span)                                                          | `signatureText`                             | `SIGNATURES[callee].doc`                                 | none               |
| A `Name` that a `let` binds before it                                                                                | as the binding                              | as the binding                                           | none               |
| A `Name` that is a root                                                                                              | `gpus: list` (`shown` of its type)          | `ROOT_DOCS`                                              | none               |
| A `Member`'s field (last `field.length` chars of its span)                                                           | `blockCount: number`                        | none                                                     | none               |
| `It`                                                                                                                 | `it: <type>`                                | "The item of the innermost `where`, `map` or `sort by`." | none               |
| Another expression (innermost whose span holds the offset; a `Binary`/`Pipe` by its `opSpan` too)                    | `shown` of its type                         | none                                                     | none               |
| A literal, a symbol name, a comment, a string's inside, blank, no statement on the line, an untyped node with no doc | none                                        |                                                          |                    |

Range: the span of the word or node matched. A rule with a doc and no type keeps the doc (title without `: type`).

- [ ] **Step 1: Write the failing tests** `hover.test.ts`, with the `at('…|…')` helper of `complete.test.ts` returning
      `hoverAt(compile(source), offset)`; one `it.each` row per table line above, asserting `title`, `doc` presence,
      `flag`, and `[from, to]` on one row each for a call, a member and a `let` read. Plus:
  - `'after a BOM, a tab and \r\n the range is on the word (#192)'`: `'﻿preset "x"\r\n\tub = cou|nt(gpus)'` →
    `from`/`to` cover `count`.
  - `'an error elsewhere or here never throws (#192)'`: every `testdata/syntax/*.preset` and `testdata/check/*.preset`
    (read by `import.meta.glob` with `?raw`, as the package's other tests do), hovered at every offset, returns without throwing.
  - `'nothing in a comment or a string (#192)'`: `'preset "x" # gp|us'` and `'description "cou|nt"'` → none.
- [ ] **Step 2:** `pnpm exec vitest run packages/webui-presets/src/hover.test.ts` → FAIL.
- [ ] **Step 3:** Implement: line and column of the offset from `linesOf`; the statement whose `span.line` is that
      line; the rules in order; the innermost expression by a recursive walk over `Expr` children (smallest span length
      holding the column). Export from `index.ts`.
- [ ] **Step 4:** Same command → PASS; `pnpm exec vitest run --project presets` → PASS.
- [ ] **Step 5:** Commit `feat: hoverAt, what a place of a preset is (#192)`.

### Task 4: Completion on demand, with docs

**Files:**

- Modify: `packages/webui-presets/src/complete.ts` (+ `complete.test.ts`),
  `app/src/features/tuning/presets/presetCode.ts` (+ `presetCode.test.ts`),
  `app/src/features/tuning/presets/presetLanguage.ts`

**Interfaces:**

- Consumes: docs (Task 2).
- Produces:
  - `complete.ts` `Item` gains `readonly doc?: string` (statements, objectives, roots, builtins, `it`) and
    `readonly flag?: string` (`pin`/`sweep` fields: `fieldFlag`).
  - `presetCompletion(source: string, pos: number, explicit = false)`: options
    `{ label: string; detail: string; doc?: string; flag?: string }[]`. With `explicit`, the "nothing typed and not
    after a dot" and "only item already typed" refusals do not apply; inside a string or a comment still null; an empty
    item list still null.
  - `presetSource` passes `ctx.explicit`; each option gets `info` = doc, plus for a `flag` the flag's
    `describeFlag(flagOf(catalog, flag))` when the catalog knows it (the catalog parameter comes in Task 5's signature
    `presetLanguage(readOnly, catalog)`; this task may take it already).

- [ ] **Step 1: Write the failing tests**:
  - `complete.test.ts` `'items carry their doc, a field its flag (#192)'`: `count` has `doc` equal to
    `SIGNATURES.count.doc`; at `'preset "x"\npin |'`, item `ot` has `flag: '-ot'`.
  - `presetCode.test.ts` `'an explicit request lists everything at the place (#192)'`: `presetCompletion('preset "x"\n', 11, true)`
    includes `pin` and `ctxTarget`; `presetCompletion('preset "x"\nub = ', 16, true)` includes `gpus` and `count`;
    `presetCompletion('preset "x"\nub = ', 16)` is null; `presetCompletion('description "', 13, true)` is null.
- [ ] **Step 2:** Run both files → FAIL.
- [ ] **Step 3:** Implement as in Interfaces. Ctrl+Space is CodeMirror's default `completionKeymap` (already on):
      check it still fires in `app/src/components/code/keys.ts` (the custom `KEYS` must not swallow it). Export
      `OPEN_COMPLETION_KEYS: ReadonlyArray<KeyBinding> = [{ key: 'Alt-i', run: startCompletion }]` (every platform: no
      `mac` field) and add it to `KEYS`; export `COMPLETION_KEYS_HINT = 'Ctrl+Space or Alt+I'` for the UI. A
      `keys.test.ts` case `'Alt+I opens the list on every platform (#192)'` asserts the binding's `key` is `'Alt-i'`, it
      has no `mac`, and its `run` is `startCompletion` (the key tests here are pure: no view in Node).
- [ ] **Step 4:** `pnpm exec vitest run --project presets --project web` → PASS.
- [ ] **Step 5:** Commit `feat: Ctrl+Space lists what may be typed anywhere in a preset, each item with its doc (#192)`.

### Task 5: Hover in the preset field

**Files:**

- Modify: `app/src/features/tuning/presets/presetCode.ts` (+ test), `presetLanguage.ts`, `PresetCodeEditor.tsx`,
  `app/src/components/code/theme.ts` (title and doc styles, if needed)

**Interfaces:**

- Consumes: `hoverAt`, `HoverInfo` (Task 3).
- Produces:
  - `presetHover(source: string, pos: number, help: (flag: string) => string | null): { from: number; to: number; title: string; doc: string | null; help: string | null } | null`
    in `presetCode.ts`: `hoverAt(compile(source), pos)` with the flag's help resolved; `compile` memoised on the last
    source (one-entry cache in the module).
  - `presetLanguage(readOnly: boolean, catalog: FlagCatalog | null): Extension`: read-only = colours + hover;
    editable = colours + completion + Format + hover. `hoverTooltip` renders a `div`: the title in the code font
    (`.cm-hover-title`), then the doc, then the help, each a text node (never HTML).
  - `PresetCodeEditor` reads `useFlags().catalog` and memoises `presetLanguage(readOnly, catalog)`.

- [ ] **Step 1: Write the failing test** `presetCode.test.ts` `'a hover resolves the flag help (#192)'`:
      `presetHover('preset "x"\npin ot = []', 16, (f) => (f === '-ot' ? 'help' : null))` gives `title` starting `ot:` and
      `help: 'help'`; on `'preset "x"\n'` at 0 the title is `preset`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; `help` = `(flag) => { const f = catalog && flagOf(catalog, flag); return f ? describeFlag(f) : null; }`.
- [ ] **Step 4:** `pnpm exec vitest run --project web` → PASS; `pnpm check` → no error.
- [ ] **Step 5:** By hand, on this Linux machine: Ctrl+Space and Alt+I each open the list (note in the PR if the
      input method takes Ctrl+Space). Then (`pnpm dev`, `http://192.168.0.20:7860/tuning`, light and dark): hover a statement, a
      builtin, a root, a field after `.`, a `let`, `it`, `pin ot`; a shipped preset (View source) hovers; the import preview
      hovers; a lint tooltip and the hover stack over an error.
- [ ] **Step 6:** Commit `feat: The preset field tells what a word is on hover (#192)`.

### Task 6: The editor's errors and the guide link

**Files:**

- Create: `app/src/features/tuning/presets/guide.ts`
- Modify: `app/src/features/tuning/presets/editor.ts` (+ `editor.test.ts`), `PresetEditor.tsx`, `ImportPreset.tsx`

**Interfaces:**

- Produces:
  - `guide.ts`: `export const PRESET_GUIDE = 'https://sharkezz.github.io/llama-webui/docs/guides/presets/';`
    (`ImportPreset`'s `GUIDE` becomes `` `${PRESET_GUIDE}#share-a-preset` ``).
  - `editor.ts`: `problemsSummary(diagnostics: ReadonlyArray<Pick<Diagnostic, 'severity'>>): string` →
    `'No problem found.'`, `'1 error'`, `'2 errors, 1 warning'`, `'1 warning'` (counts with `plural` of `lib/format.ts`).

- [ ] **Step 1: Write the failing test** `editor.test.ts` `'the problems summary (#192)'` with the four values above.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `problemsSummary`; in `PresetEditor.tsx` remove the `<ul aria-label="Diagnostics">`, `goTo`
      and their imports; `aria-describedby={listId}` now points to `<p id={listId} className="sr-only">{problemsSummary(diagnostics)}</p>`;
      in `SheetHeader`, after `SheetDescription`, an `<a href={PRESET_GUIDE} target="_blank" rel="noreferrer">` "Preset
      language guide" with the `ExternalLink` icon, styled like `ImportPreset`'s guide link; beside the Format button, a
      muted hint "Complete: Ctrl+Space or Alt+I" (`COMPLETION_KEYS_HINT`), only when the preset is editable.
- [ ] **Step 4:** `pnpm exec vitest run --project web` → PASS; `pnpm lint` → clean.
- [ ] **Step 5:** By hand: the list is gone, the link opens the guide, a screen reader name/description of the field
      reads the summary (DevTools accessibility pane), Escape still closes the panel; a shipped preset: Ctrl+Space and
      Shift+Alt+F do nothing.
- [ ] **Step 6:** Commit `feat: The preset editor drops its problems list and links to the guide (#192)`.

### Task 7: Docs, verification, PR

**Files:**

- Modify: `site/content/docs/guides/presets.mdx` ("Edit it next to what it gives": Ctrl+Space or Alt+I with `<Kbd>`,
  noting that the system may take Ctrl+Space (input source switch), hover, the
  list sentence removed; "Share a preset" keeps "listed under it" for the import preview),
  `site/content/developers/presets.mdx` (`hoverAt`, `Compiled.types`/`letTypes`, `docs.ts`, `Signature.doc`),
  `site/content/developers/frontend.mdx` ("Code fields": hover in read-only fields, completion on demand,
  `presetHover`)

- [ ] **Step 1:** Write the doc changes; `pnpm site:build && pnpm --dir site check-links` → no broken link.
- [ ] **Step 2:** `pnpm lint`, `pnpm check` (`pnpm check 2>&1 | grep -c 'effect('` → 0), `pnpm test` → all green.
- [ ] **Step 3:** Commit `docs: Completion on demand and hover in the preset editor (#192)`; push
      `feat/preset-hover`; `gh pr create --base feat/code-editor` with a body (what changes, tests, docs, "Stacked on
      #190") ending with the Claude Code line; add the PR to Project #8.
