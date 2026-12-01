# Preset language service: completion on demand, hover, values on this machine

Two pull requests on top of the code editor (#189, PR #190), in this order:

| PR  | What it delivers                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Ctrl+Space opens the completion list anywhere; hover shows a word's type and doc; the problems list under the editor goes; a link to the guide in the editor's header |
| P2  | Hover adds the value of the expression on this machine (and model), evaluated in the browser with the context the server's evaluation used                            |

Each PR gets its plan in `docs/superpowers/plans/` before its work starts.

## Why

Writing a preset today means knowing the language by heart or keeping the guide open beside it. The completion list
only opens once a word is typed, nothing tells what a name is or what a builtin takes, and a flag value built through
several `let`s (a `-ot` regex over a filtered list of layers, say) can only be checked by its final value in **On this
machine**. The user wants the editor itself to answer "what can I write here", "what is this" and "what does this give
on my machine", the way a language server does in an IDE, basic for now.

## Decisions (2026-12-01, with the user)

- **No Language Server Protocol.** Presets are only edited in the app; nothing outside it is planned. The language
  already runs in the browser, pure and synchronous (`@llama-webui/presets`), so the features are pure functions of the
  package wired to CodeMirror directly, like today's completion. `@codemirror/lsp-client` was ruled out: it needs a
  server speaking JSON-RPC (a Web Worker or `/ws`), makes every answer asynchronous (today the list opens at the
  keystroke) and adds `vscode-languageserver-protocol`, `marked` and `@codemirror/language` to the `codemirror` chunk.
- **Completion on demand**: a key combination opens the list where nothing is typed.
- **Errors**: underlined in place with the exact message on hover (already the case). The "Ln x, Col y" list under the
  editor is removed. Kept: the message above the cursor while focused (the keyboard's and screen reader's way to it),
  the marker in the margin.
- **Hover**: a word's type and a sentence of doc (detail below), in P1.
- **Values on this machine**: planned now, delivered in P2, **evaluated in the browser** (not returned by the server):
  any sub-expression gets its value with no round trip.
- **The evaluation returns the context it used** (P2): the machine as the server read it for that evaluation, and the
  estimate the flags, variables and sweeps were evaluated around, kept even when they then fail. The hover evaluates
  with exactly what the server used, so its value is the one behind **On this machine**, and a failing `-ot` still
  shows the values that lead to its failure. Cost accepted: a field more in the evaluate response (contract, golden,
  OpenAPI) and a few KiB per evaluation (the `--help` flag names, mostly).
- **A link to the guide** in the preset editor's header.

## Goals

- Ctrl+Space anywhere in an editable preset field lists what may be typed there.
- Hovering any word or expression of a preset shows what it is: its type, and for a name of the language a sentence
  saying what it does.
- In the preset editor with a model selected on the Tuning page, hovering an expression also shows its value on this
  machine.
- The preset editor no longer lists problems under the code (the import preview keeps its list).

## Non-goals

- Editing presets outside the app, a `.preset` file type for other editors, LSP.
- Go to definition, find references, rename, signature help while typing a call, document outline: possible later on
  the same lookup, not in these PRs.
- Values of the run roots (`pp`, `tg`, `ctx`, `vramPeakMib`, `draftAcceptPct`): there is no run to read them from.
- Values inside a `where`, `map` or `sort by` body: `it` changes with each item, so there is no one value.

## Anti-goals

- A hover that lies: a value computed on another draft, another model or another context than the one shown, or a type
  that differs from what the checker uses for its diagnostics.
- Typing that gets slower: nothing new runs at each keystroke beyond what runs today; hover work runs on hover.
- The language's code duplicated in the web app: lookups, types and docs live in the package, tested in Node.

## Where things stand

- **Completion** (`packages/webui-presets/src/complete.ts`) reads the tokens of the line before the cursor: statements
  and objectives at line start, `pin`/`sweep` fields, a root's fields after a `.`, `let`s, roots, builtins with their
  signature, `it` and device fields inside a pipe. `presetCompletion` (`app/src/features/tuning/presets/presetCode.ts`)
  returns nothing unless a word is typed or the cursor follows a `.`. CodeMirror's `completionKeymap` (Ctrl+Space →
  `startCompletion`) is on by default in `autocompletion()` (`app/src/components/code/keys.ts`), but the source
  ignores `ctx.explicit`, so Ctrl+Space on an empty place shows nothing.
- **Diagnostics** are underlined (`@codemirror/lint`), with the message on hover, above the cursor while focused
  (`components/code/lint.ts`, `cursorDiagnostics`) and a marker in the margin (`gutter`). `PresetEditor.tsx` also lists
  them under the code (`<ul id={listId} aria-label="Diagnostics">`, a click selects the problem), and that list is the
  field's `aria-describedby`.
- **Types**: the checker (`packages/webui-presets/src/checker.ts`) computes an `Annotation` (type, reads) for each
  expression it checks (`State.annotations: Map<Expr, Annotation>`) and a `LetEntry` per `let`, but `Compiled` exposes
  neither. Spans (`ast.ts`) are 1-based line and column with a length, on one line.
- **Hover** exists in `ArgsEditor` (`argsLanguage.ts`, `hoverTooltip`, a flag's help from the catalogue of `useFlags()`).
  The preset field in read-only mode (shipped preset, import preview) has colours only (`presetLanguage(readOnly)`).
- **Evaluation**: `evaluate` and `evaluator` (`packages/webui-presets/src/eval.ts`) are pure and browser-safe;
  `evaluator({ program, context, stage })` evaluates the `let`s up to a stage in order with one step budget
  (`LIMITS.steps`). The server evaluates a draft for **On this machine** (`useEvaluation`, `POST` evaluate, 300 ms after
  the last change), which returns `estimate` (an `Estimate`, turned into what the language reads by `estimateView` of
  `resolve.ts`). The machine context without `estimate` (`PresetMachine`) is fetched by `ContextTree.tsx`
  (`GET /api/tuning/preset-context`, the Tuning page's model, projector and draft).

## Approaches considered

1. **LSP through `@codemirror/lsp-client`** and a language server in a Web Worker. Reusable outside the app, standard.
   Rejected: nothing outside the app is wanted, it costs a protocol layer, asynchrony and ~bundle weight for the same
   features.
2. **A language service in `@llama-webui/presets`** (pure functions over source and offset) **wired to CodeMirror**
   with `hoverTooltip` and the existing completion source. **Chosen**: same shape as `complete`, `marks` and
   `formatSource` today, tested in Node, synchronous.

For the values (P2):

1. **Evaluate in the browser** with the context of the last evaluation and the `let`s before the hovered expression.
   **Chosen**: any sub-expression, no round trip, same code as the server.
2. **The server returns each `let`'s value** with the evaluation. Simpler and exactly the server's numbers, but only
   `let`s and statements, a contract change (`golden.json`), and the 300 ms wait.

## P1: completion on demand, hover, the editor's errors

### Completion on demand

- `presetCompletion(source, pos, explicit)`: when `explicit` (CodeMirror's `ctx.explicit`, set by Ctrl+Space), return
  every candidate at `pos` even with nothing typed (line start: statements and objectives; after `pin`/`sweep`: fields;
  in an expression: `let`s, roots, builtins, and `it` and item fields in a pipe). Typing keeps today's behaviour. Inside
  a string or a comment, still nothing.
- The key is CodeMirror's default, Ctrl+Space (Cmd+Space is taken by macOS; CodeMirror also binds Alt+` there). Shown
  in the editor's header hint and in the guide.
- Each completion item gets the same doc sentence as hover, in the list's info panel (`info`), as `ArgsEditor` does.

### Hover: what is under the pointer

New module in the package, `packages/webui-presets/src/hover.ts`, exported from `index.ts`:

```ts
export interface HoverInfo {
  /** The range the hover covers, offsets in the source (UTF-16, as CodeMirror counts). */
  readonly from: number;
  readonly to: number;
  /** One line in code style: `clamp(number, number, number) → number`, `let layers: list of numbers`, `gpus: list of devices`. */
  readonly title: string;
  /** A sentence of doc, when the word is a name of the language. */
  readonly doc: Option<string>;
  /** The expression to evaluate for a value (P2): none for a statement word, a pipe body or a run root. */
  readonly expr: Option<Expr>;
}
export const hoverAt: (compiled: Compiled, offset: number) => Option<HoverInfo>;
```

It finds the innermost node under the offset, from the program's statements and their expressions (spans converted to
offsets once per source, BOM aware, as `offsetOf` does), and answers by kind:

| Under the pointer                                                   | Title                                            | Doc                                   |
| ------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------- |
| A statement word (`pin`, `flag`, `sweep`, `let`…)                   | the word                                         | what the statement does               |
| An objective (`ctxTarget`, `ub`…)                                   | `ctxTarget: number` (its target type)            | what it asks of the estimator         |
| A `pin`/`sweep` field (`ctx`, `ub`, `fa`…)                          | `ctx → -c` (`fieldFlag`)                         | the flag's help from the catalogue    |
| A `flag "NAME"` / `env "NAME"` name                                 | the flag or variable                             | the flag's help (none for a variable) |
| A builtin name in a call                                            | its signature (`signatureText` of `complete.ts`) | what it computes                      |
| A root (`gpus`, `model`, `estimate`, `pp`…)                         | `gpus: list of devices` and its stage            | what it holds                         |
| A field after `.` (`model.layers`)                                  | `blockCount: number`                             | none (the Schema has no descriptions) |
| A `let` name, where bound or read                                   | `let name: type`                                 | its defining expression, formatted    |
| `it`                                                                | `it: <item type>`                                | the item of the innermost operation   |
| Any other expression (an operator, a literal, `if`, a list, a pipe) | its type (`show`)                                | none                                  |

The type is the checker's annotation of that node, so it is the type the diagnostics use. For that the checker exposes
it: `Compiled` gains `types: ReadonlyMap<Expr, Type>` (from `State.annotations`) and `letTypes:
ReadonlyMap<string, Type>`. An expression the checker could not type (after an error) has no type: the hover then shows
the doc alone, or nothing.

Docs live in the package, in English, next to what they document: a `doc` field on each `Signature`
(`signatures.ts`), and a table for statements, objectives and roots (`docs.ts`). A test fails when a builtin, a
statement word, an objective or a root has no doc. The flag help comes from the app (`useFlags()` catalogue,
`describeFlag` of `components/args/argsCode.ts`), passed to the hover as a lookup, so the package stays free of it.

### Wiring in the editor

- `presetLanguage` gains a `hoverTooltip` that compiles the current text (memoised per document, the same `compile`
  the editor already runs for diagnostics: reuse its result rather than compile twice) and renders `HoverInfo`: title in
  the code font, doc below, in the tooltip surface of `theme.ts`. Over an underlined problem, the lint tooltip and this
  one stack (lint's first), as CodeMirror does by default.
- Hover is on in read-only fields too (a shipped preset, the import preview): reading a preset is where it helps most.
  Completion and Format stay off there.
- The hover delay is CodeMirror's default (300 ms).

### The editor's errors

- The import preview keeps its "Errors" part (settled): it is a review before importing, not an editor, and seeing
  every error at once is what it is for. It only gains hover.
- Remove the diagnostics list from `PresetEditor.tsx` and `goTo`. The field's `aria-describedby` points to a visually
  hidden summary (`2 errors, 1 warning`, `No problem found.`) through `plural` of `lib/format.ts`; the details stay
  reachable by keyboard through the message above the cursor.
- The server's diagnostics of a refused Save are already merged into what the editor underlines: unchanged.

### The guide link

The editor's `SheetHeader` gets a link "Preset language guide" (external, new tab) to
`https://sharkezz.github.io/llama-webui/docs/guides/presets/`, beside the description, like `ImportPreset`'s `GUIDE`
(one shared constant).

## P2: values on this machine

### What the evaluation returns

The server evaluates a draft against a machine it reads live (`TuningHardware.read`: free VRAM from the monitor, RAM
from the last snapshot) at each request, and drops the estimate when a later stage fails (`evaluatePreset` in
`app/server/tuning/recommend.ts`; the evaluate handler in `app/server/presets/http.ts` returns early, without context,
on a draft that does not compile). A context fetched once by the web would drift from it, and the estimate would be
missing exactly when a flag fails. So `PresetEvaluation` (`packages/webui-shared/src/presets.ts`) gains:

- `machine: PresetMachine`: the context the server built for this evaluation (`presetContext({ hw, model, software })`),
  also on a draft that does not compile (the handler reads the inputs before compiling).
- `around: EstimateView | null` (the schema of `PresetContext.fields.estimate`): `estimateView` of the estimate the
  flags, variables and sweeps were evaluated around, set as soon as the objective and the pins resolve, whatever
  happens after (a stage's error, a refusal). Null when the objective or the pins fail, or the draft does not compile.

Both with OpenAPI descriptions (`openapi.test.ts`); `golden.json` updated (`UPDATE_GOLDEN=1`) and its diff read.

### In the editor

- **Which evaluation**: `useEvaluation` also returns the source it evaluated. The hover uses the last evaluation's
  `machine` whatever its source (the machine does not depend on the draft), and its `around` only when that source is
  the current draft (the estimate does). An expression that reads `estimate` with no usable `around` shows
  "evaluating…" while an evaluation is in flight, else no value.
- **Evaluation**: a pure function in the package, `valueAt(compiled, info, context)`: build the `evaluator` with the
  context (`machine`, plus `estimate` from `around` when usable) at stage 2, then evaluate `info.expr` in the scope of
  the `let`s before it. Same step budget as the server (`LIMITS.steps`), fresh per hover. A failure shows its message
  (a division by zero on this machine, say), the one of a `let` it reads included, instead of a value.
- **Errors elsewhere** (settled): a value shows as soon as the hovered expression has a type and evaluates, even when
  the draft has errors elsewhere (mid-edit it nearly always has one).
- **Display**: a line "On this machine: `<value>`" under the title, the value formatted in the language's syntax
  (numbers, strings quoted, lists in brackets, records as `{ … }`), truncated past a few lines with an ellipsis. A
  number whose name ends in `Bytes` also shows with `fmtBytes`, as the context names its units.
- **No value** without a model on the Tuning page (no evaluation), in the import preview, for a run root, inside a pipe
  body, or for an expression the checker could not type.
- `ContextTree.tsx` keeps its own fetch (its tree shows before any evaluation); unchanged.

## Tests

- Package (Vitest, project `presets`): `hoverAt` per row of the table, offsets with a BOM and tabs, an untyped
  expression after an error; every doc present; `presetCompletion(…, explicit)` at line start, after `pin`, in an
  expression, in a string; `valueAt` on the `testdata/resolve` contexts, a `let` chain, an `estimate` read, a failure,
  the step budget.
- Server: `evaluatePreset` returns `machine` and `around` when a flag fails and when a value is refused; the handler
  returns `machine` on a draft that does not compile; contract golden updated.
- App (Node tests of the pure parts, as `presetCode.test.ts`): the summary text; the value formatting.
- By hand in Chrome, light and dark: Ctrl+Space at line start, after `pin `, after `=`; hover on each kind; a shipped
  preset; the import preview; a value over a `-ot` built from `let`s; screen reader text of the summary.

## Docs (same PRs)

- `site/content/docs/guides/presets.mdx`: Ctrl+Space, hover, values (P2), the list gone (its "Errors and warnings"
  section says where errors show).
- `site/content/developers/presets.mdx`: `hoverAt`, `valueAt`, `Compiled.types`, `docs.ts`.
- `site/content/developers/frontend.mdx` ("Code fields"): hover in read-only fields, completion on demand.
- The HTTP reference is generated from the schema's annotations: nothing to write by hand.
- Screenshots of the preset editor: no retake for P1 unless the user asks (the list's removal is the visible change;
  see issue #191).

## Left to the builder

- How the hover finds the innermost node (a walk of the AST per hover is fine: presets are small, `LIMITS`).
- Exact doc sentences, from the guide and `developers/presets.mdx`.
- Value truncation length.
- Where `HoverInfo` rendering lives (`presetLanguage.ts` or a small `presetHover.ts`).
