# Split the Arguments Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Break up `ArgsEditor` (`app/src/components/args/ArgsEditor.tsx`). Repowise scores it 1/10:

- `complex_method`, critical: cyclomatic complexity 32;
- `large_method`: 140 lines;
- no test at all.

The arguments editor of profiles, Benchmark and Tuning must type, complete, warn and render exactly as today.

**Architecture:** the component is split three ways.

- **Its decisions become pure functions** in `argsEditorLook.ts`, tested in Node like `benchFormLook.ts`:
  - the problems of the arguments;
  - the flag whose help shows;
  - the text and cursor after a completion;
  - what a key does with the list open;
  - the hint under the field.
- **The aria wiring of the combobox** (cmdk's ids copied onto the textarea, the selected item kept in view) moves into a hook, `useListAria.ts`.
- **The list of suggestions and the messages under the field** become components in `ArgsEditorParts.tsx`.

`ArgsEditor` keeps its state and wires these together.

**Tech Stack:** React 19 (React Compiler lint rules), cmdk, Vitest in Node without a DOM, puppeteer-core for the before/after check.

**Spec:** none, this is a refactor. The behaviour to keep is `ArgsEditor.tsx` at master `e1341c6bf`.

## Global Constraints

- **Same output:**
  - the same DOM, classes, texts and `aria-*` for every state;
  - the same calls to `onChange`;
  - the same cursor after a completion;
  - the same key handling: Tab always completes, and Enter completes only after the arrows, never at the end of an IME composition.
- **Props unchanged:** `ArgsEditor` keeps its props and its default values. Its three users (`ProfileForm`, `BenchFormSections`, `ModelCard`) do not change.
- **`argsEditorLook.ts`** imports neither React nor a component. It may import from `@llama-webui/shared`, from `effect` (`Option`) and from `./argsText`.
- **React rules** of `conventions.mdx` › React:
  - no `react-hooks/…` directive;
  - the existing `react/exhaustive-effect-dependencies` suppression moves with its effect, with its reason;
  - a `.tsx` file exports only components (`only-export-components`).
- **No sorting** of props or keys. Comments stay in English.
- **Each commit** has `pnpm lint`, `pnpm check` and the `web` tests green. The full `pnpm test` runs before the PR.
- **Ports:** never 7860. The before/after check runs on 7861 (`192.168.0.20`) with a copy of the data directory, so the flag catalog loads. It loads no model (memory: never on the iGPU).

## Review Focus

1. **`argsProblems`:**
   - A refused flag is not also listed as unknown, including in its `--x=1` form.
   - The refused messages are deduplicated.
   - Without a catalog, nothing is unknown.
   - A parse error gives no problems.
2. **`flagUnderCursor`:**
   - The word itself first.
   - A value (a word that does not start with `-`) gets the help of the flag before it; a word starting with `-` never does.
   - Nothing without a catalog.
3. **`acceptFlag`:** the name replaces the word under the cursor, followed by a single space (one space already after the word is absorbed), and the cursor lands after that space.
4. **`keyAction`:**
   - nothing when the list is empty;
   - Tab completes;
   - Enter completes only after an arrow and outside an IME composition;
   - Escape dismisses;
   - every other key keeps its role, without `preventDefault`;
   - the arrows wrap around the list.
5. **The hint under the field,** in order: the flag's help, otherwise the catalog's error, otherwise the "Type “-”" hint, otherwise nothing (`catalog={false}`).
6. **The aria wiring:** the textarea's `aria-controls` and `aria-activedescendant` follow cmdk's ids while the list is open, and are removed once it closes. The selected item is scrolled into view when `active` changes.

---

### Task 0: Baseline (done before the plan was written)

Master was built and run on 7861 with a copy of the data directory. The script `ae-drive.mjs` (scratchpad, puppeteer-core) drives both editors of `/bench` through 28 steps and records, after each one:

- the editor's DOM, with React's and cmdk's ids normalized;
- its value and cursor;
- its focus.

The steps:

- completion with the arrows then Enter;
- Tab;
- a value's help;
- refused and unknown flags;
- a parse error;
- Escape and reopening;
- wrapping with ArrowUp;
- Enter without the arrows;
- a click on a suggestion;
- blur and refocus;
- the llama-bench editor, which has no catalog.

Two runs gave identical output (`ae-before.json`).

### Task 1: The decisions, pure (`argsEditorLook.ts`)

**Files:** create `app/src/components/args/argsEditorLook.ts` and `argsEditorLook.test.ts`; modify `ArgsEditor.tsx`.

**Interfaces:**

- `reservedIssue(arg): Option<string>`, moved as is.
- `argsProblems(parsed: string[] | { error: string }, catalog: FlagCatalog | null, issue): { refused: string[]; unknown: string[] }`: the body of today's `useMemo`.
- `flagUnderCursor(catalog: FlagCatalog | null, at: { word: string; previous: string }): Flag | undefined`.
- `acceptFlag(value: string, at: { start: number; end: number }, name: string): { text: string; cursor: number }`.
- `KeyAction = 'next' | 'previous' | 'accept' | 'dismiss'`.
- `keyAction(key: string, count: number, navigated: boolean, composing: boolean): KeyAction | null`.
- `stepActive(active: number, action: 'next' | 'previous', count: number): number`.
- `pickSuggestion(suggestions: string[], active: number): string`.
- `tracksCursor(key: string): boolean`: whether a key-up rereads the cursor. False for the five keys the list handles.
- `suggestionHelp(help: string): string`: the help without its `(env: …)`.
- `EditorHint = { kind: 'flag'; text: string } | { kind: 'unavailable'; error: string } | { kind: 'usage' }`.
- `editorHint(flag: Flag | undefined, catalogError: string | null | undefined, withCatalog: boolean): EditorHint | null`, keeping today's truthiness for `catalogError`.

Steps:

- [ ] Write the test first against a small catalog built with `catalogFrom`, run it, and watch it fail (missing module).
- [ ] Move the code. `pnpm exec vitest run --project web app/src/components/args`: PASS.
- [ ] `pnpm check` and `pnpm lint`. Commit: `refactor: The decisions of the arguments editor as pure functions`.

### Task 2: The aria hook and the parts

**Files:** create `useListAria.ts` (`copyListIds` and the two layout effects, as `useListAria(field, list, open, active)`) and `ArgsEditorParts.tsx` (`FlagSuggestions`, `ArgsMessages`); modify `ArgsEditor.tsx`.

Steps:

- [ ] Move the code. Keep the comment that says why the ids are written in the DOM, and the suppression with its reason.
- [ ] `pnpm check`, `pnpm lint`, the `web` tests. `repowise update`, then `get_health` on the three files: no critical finding.
- [ ] Commit: `refactor: Split the arguments editor into its parts`.

### Task 3: Same editor in the browser, then the PR

- [ ] Build the branch and run it on 7861 with the same data copy. Run `ae-drive.mjs` and compare it with `ae-before.json`. Expected: identical, every step.
- [ ] Full `pnpm test`, `pnpm lint`, `pnpm check`.
- [ ] Final review by a fresh reviewer, with the Review Focus above.
- [ ] Stop the instance and delete the copies. Push `refactor/args-editor`, then open the PR `refactor: Split the arguments editor`. Do not merge it.
