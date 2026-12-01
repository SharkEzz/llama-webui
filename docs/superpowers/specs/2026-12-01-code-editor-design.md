# Code fields on CodeMirror 6

Date: 2026-12-01. Follows L3b (#176, PR #186, stacked on PR #181); neither is merged. Branch `feat/code-editor`,
created from `feat/custom-presets`. Full design, approved by the owner in conversation; fixes #189.

## Intent

The app's code fields are a home-made textarea (`app/src/components/CodeTextarea.tsx`): a transparent `<textarea>`
over a highlighted `<pre>`. It colours and underlines, but it cannot show a message where the problem is, its
completion list is placed by hand from a caret marker, the cursor after a completion races the new value (#189), and
there is no formatting. The preset language of L3b made this the bottleneck: a preset is a real program. The owner
wants, from a real editor library: **errors in place in the code, completion, formatting**.

## Goals, non-goals, anti-goals

- **Goals**
  - One editor component on CodeMirror 6 replaces `CodeTextarea` in **all four** code fields: `PresetCode` (preset
    editor), `ArgsEditor`, `EnvEditor` (Profiles, Bench, Tuning), `EnvField` (Settings); the read-only source preview
    of `ImportPreset` uses it too (read-only). `CodeTextarea` and the two `<pre>` highlighters' caret logic go away.
    _(My call: otherwise the app keeps two kinds of code field that look and behave differently.)_
  - Errors in place (owner's choice): wavy underline kept, a marker in a gutter on the line, the message in a tooltip on
    hover of the code or the marker and when the cursor is inside the problem. The "Ln x, Col y" list under the preset
    field stays (overview, screen readers), a click still puts the cursor on the problem.
  - Completion inside the editor: the preset language from `complete()`, llama-server flags from `flagSuggestions()`;
    same keys as today (Tab picks; arrows then Enter picks; Enter alone is a new line; Escape closes the list without
    closing the sheet around the field).
  - Formatting of a preset **on demand** (owner's choice): Shift+Alt+F and a "Format" button in the preset editor. It
    rewrites in the canonical style of `format()` **and keeps comments and blank lines**.
  - #189 closes: the editor owns cursor and value in one transaction.
- **Non-goals**: format on save; formatting of env variables; a new highlighter for chat code blocks (shiki stays);
  search/replace, folding, multiple cursors, bracket matching beyond auto-close (not asked); any change to the preset
  language itself; Monaco.
- **Anti-goals**: a field that loses typed characters or moves the cursor on its own (the bug #189 describes); the
  editor ignoring the light/dark theme or using colours outside the Obsidian Aurora tokens; a format that drops a
  comment or changes what a preset means; a field less accessible than today (labels, `aria-describedby`,
  `aria-invalid`, keyboard only).

## Constraints

- Client bundle: the `wire` profiling scenario measures each page's JS/CSS (threshold 0.5 % / 512 B, check not
  required). The editor will grow Profiles, Bench, Tuning and Settings; the PR states the measured growth.
  Reference today: Tuning page chunk ≈ 38 KB gzip, `index` ≈ 295 KB gzip.
- Theme: `@llama-webui/theme` tokens are CSS variables (`--tone-blue`, `--well`, `--destructive`, …, oklch), light and
  dark; the CodeMirror theme reads them with `var(--…)`, no copied colour, no separate dark theme.
- React 19 + React Compiler; the lint rules on effects (`react/exhaustive-effect-dependencies`,
  `react/set-state-in-effect`, react-doctor) apply.
- No component test: the web Vitest project runs in `node`. Logic goes in pure functions tested in node; the editor
  itself is checked by hand in the browser.
- Dependencies: pnpm `minimumReleaseAge: 60`; a dependency named by two packages goes into the `catalog:`.
- Docs in the same PR (`site/content/`, mapping table in `developers/contributing/workflow.mdx`); screenshots retaken
  only if the change is visible enough (memory: batch retakes).

## Approaches

| Approach                                                                                   | Trade-off                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CodeMirror 6 directly, one small in-house `CodeEditor` component** (chosen by the owner) | Only the `@codemirror/*` packages used; full control of the controlled value and of reconfiguration; ~150 lines to write and check by hand (value sync, compartments).                                                                                                                             |
| `@uiw/react-codemirror`                                                                    | Ready `<CodeMirror value onChange extensions/>`; depends on the `codemirror` meta-package (basicSetup), `@codemirror/theme-one-dark` and `@babel/runtime`, part of which may land in the bundle even with basicSetup off; our language, completion, lint and theme extensions are to write anyway. |
| Monaco (`@monaco-editor/react`)                                                            | Rejected: several MB, web workers, themes as hex colours (cannot follow the CSS tokens), loader from a CDN by default (the app runs offline).                                                                                                                                                      |

## Design

### Packages

`@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/autocomplete`, `@codemirror/lint` as
dependencies of `app/` (not the `codemirror` meta-package). No Lezer grammar: the preset language already has its
lexer; `@codemirror/language` only if a feature turns out to need it _(my call, to save weight)_.

Loading (owner's choice): CodeMirror is part of the shared chunk of the pages with a code field, loaded up front; no
lazy loading, no placeholder state. The PR states each page's measured growth (`wire`, expected red, not required);
the chunk is `immutable`, paid once per version.

### `CodeEditor` (`app/src/components/code/CodeEditor.tsx`)

- Props close to `CodeTextarea`'s: `value`, `onChange(value)`, `readOnly`, `rows` + `fixed` (fixed height and scroll,
  or grows with the text, `min-h` as today), `placeholder`, `id`, `aria-label`/`aria-labelledby`,
  `aria-describedby`, `aria-invalid`, `extensions` (the field's language, completion, lint), `onBlur`/`onFocus`, and a
  `ref` handle exposing `focus()` and `select(from, to)` (used by the diagnostics list).
- One `EditorView` created on mount, destroyed on unmount. `readOnly`, `extensions` and the a11y attributes go through
  `Compartment`s and are reconfigured, never by recreating the view.
- Controlled value: a user transaction calls `onChange` with the new document; when `value` changes from outside and
  differs from the document, one transaction replaces the document and keeps the selection clamped. An accepted
  completion is one transaction (text + cursor): no rAF, no layout effect (#189).
- `@codemirror/commands` default + history keymaps, `indentWithTab` **off** (Tab is for completion and leaving the
  field), auto-close of brackets and quotes, line wrapping (as today).
- Look: the same box as today (`rounded-lg border`, `bg-well`, `inset-shadow-well`, `font-mono text-xs leading-5`,
  focus ring, `aria-invalid` ring) on the wrapper; inside, an `EditorView.theme` written with the theme variables.

### Shared pieces (`app/src/components/code/`)

- `tones.ts`: a `MarkDecoration` per tone class (keyword, target, string, number, builtin, root, comment, flag,
  refused, unknown, env key…), colours as `var(--tone-*)` etc., used by both languages.
- `lint.ts`: diagnostics → CodeMirror `Diagnostic` (`{ from, to, severity, message }`) as a pure function, pushed with
  `setDiagnostics` (the app computes diagnostics itself; no async linter). Gutter marker (`lintGutter`) where the field
  has a gutter, tooltip on hover, and on cursor entry.
- `completion.ts`: the completion list styled like today's (label in mono, detail muted, glass surface), max height
  with scroll.

### Preset editor (`app/src/features/tuning/presets/`)

- `PresetCode` becomes a thin wrapper: `CodeEditor` + a preset extension:
  - highlighting: a `ViewPlugin` decorating the visible lines from `marks()` (pure function `presetDecorations(source)`
    tested in node, replacing `highlightPreset`'s span building);
  - completion: a `CompletionSource` from `complete({ source, offset })`, opened while a word is typed or after a dot,
    as today; `accept()` from `editor.ts` decides the inserted text (kept and tested);
  - diagnostics: `shownDiagnostics(...)` → `lint.ts` (with `offsetOf` for positions);
  - gutter: line numbers + lint markers (this field only).
- `PresetEditor`: a "Format" button next to the diagnostics list (and Shift+Alt+F inside the field); disabled for a
  shipped preset (read-only). The list's `goTo` uses the editor handle.
- `ImportPreset`: the reviewed source in a read-only `CodeEditor` with the same extension (max height and scroll kept).

### Formatter that keeps comments (`packages/webui-presets/src/format.ts`)

- New `formatSource(source: string): string`, pure, tested in `format.test.ts`. The language is one statement per
  line with `#` comments to the end of the line, so it is line-based: each line that parses is rewritten by the
  existing `statement()` printing, its trailing comment kept after one space; comment-only lines kept (indent
  removed); runs of blank lines collapsed to one, none at the start, one final newline; a line that does not parse is
  kept as written. Property: `compile(formatSource(s))` gives the same program as `compile(s)`, and
  `formatSource` is idempotent.
- Applied in the editor as one transaction (undoable with Ctrl+Z), cursor kept on the same statement line.

### `ArgsEditor`

- `CodeEditor` + an args extension: decorations from the same token rules as `highlightArgs` (known flag, refused,
  unknown, quoted value), completion from `flagSuggestions(catalog, word)`, accepted as `name + ' '` (today's rule) in
  one transaction.
- The completion list is CodeMirror's box at the cursor, like the preset field (owner's choice: it looks better than
  today's full-width list under the field). An item shows the flag and its value placeholder; the help text no longer
  fits in the row.
- Help of a flag on **hover** of the flag in the code (owner's request): a `hoverTooltip` with `describeFlag(flag)`.
  _(My call)_: the selected completion item also shows that help in CodeMirror's `info` panel next to the list, and
  the help line of the flag under the cursor stays under the field, because a hover cannot be reached by keyboard.
- Refused and unknown flags become diagnostics in place (error and warning) with their message; the parse error too.
  The texts under the field stay as a summary.
- The landing copy of this field, `site/src/landing/sections/ArgsEditorDemo.tsx`, is updated in the same PR (list at
  the cursor). Profiles screenshots are retaken only if a captured screen shows the list.
- No gutter (small field): underline + tooltip only.
- _(My call, cheap)_: Shift+Alt+F also formats args with the existing `formatArgs(parseArgs(text))` when they parse.
- `catalog={false}` (llama-bench): no completion, no unknown-flag warning, as today.

### `EnvEditor` and `EnvField`

- `CodeEditor` + an env extension: key/`=`/value decorations from `highlightEnv`'s rules; a malformed line is an error
  diagnostic in place (from `parseEnv`'s message); no gutter. `EnvField` keeps its commit on blur.

### Removed

`CodeTextarea.tsx`, the caret marker and `placeList`/`copyListIds`/`MutationObserver` code, the React-node
highlighters (replaced by decoration functions; their tests move to the new functions).

### Docs

`site/content/docs/guides/presets.mdx` and `docs/tuning.mdx` (errors in place, Format and Shift+Alt+F),
`developers/frontend.mdx` (the code editor component), `developers/presets.mdx` (`formatSource` keeps comments);
`docs/profiles.mdx` if it describes the args field's keys.

## Verification

- `pnpm lint`, `pnpm check`, `pnpm test` green; new node tests for `formatSource`, `presetDecorations`, args/env
  decorations and diagnostics, `lint.ts` conversion, `accept`.
- `pnpm build` then `pnpm profiling wire --base feat/custom-presets` to state each page's growth in the PR.
- By hand in the browser (`pnpm dev`, http://192.168.0.20:7860), light and dark: preset editor (typing, completion by
  Tab / arrows+Enter / mouse, fast typing right after a completion, Escape inside the sheet, tooltip on hover and on
  cursor, gutter marker, list click, Format then Ctrl+Z, shipped preset read-only), Import review preview, ArgsEditor
  in Profiles / Bench (both fields) / Tuning (#189 trial: accept then type at once), EnvEditor and Settings' EnvField
  (commit on blur), keyboard only and a screen reader pass on labels.

## Left to the builder

Exact class names and file split under `app/src/components/code/`; how decorations are computed (whole document vs
visible ranges) as long as typing stays smooth on a 200-line preset; the completion list's exact styling within the
tokens; whether `rows`/`fixed` map to `min-height`/`max-height` or a fixed `height`.
