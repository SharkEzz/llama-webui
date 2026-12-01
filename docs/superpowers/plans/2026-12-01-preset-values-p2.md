# Preset language service P2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the preset editor with a model selected, hovering an expression also shows its value on this machine,
evaluated in the browser with the context the server's last evaluation used.

**Architecture:** The evaluate endpoint returns the context it built (`machine`) and the estimate the flags were
evaluated around (`around`). The package gains `valueAt` (evaluate one expression of a compiled preset in that context,
the `let`s the checker kept in scope) and `showValue` (a value in the language's syntax); `hoverAt` says which
expression a hover's value is. The app passes the last evaluation to the CodeMirror hover through a ref, so nothing
runs per keystroke.

**Tech Stack:** TypeScript 7, Effect (`Schema`, `Option`, `Result`, `Array`) in the shared and presets packages and the
server, React 19, CodeMirror 6 `hoverTooltip`, Vitest (projects `presets`, `server`, `shared`, `web`).

**Spec:** `docs/superpowers/specs/2026-12-01-preset-language-service-design.md` (sections "Decisions", "P2: values on
this machine", "Tests", "Docs").

## Global Constraints

- Branch `feat/preset-values` from `feat/preset-hover` (P1, PR #194); PR stacked on #194 (base `feat/preset-hover`),
  added to Project #8. Test names end with `(#193)` (the issue covers P1 and P2).
- UI text, comments, test names, commits and PR in English; numbers in the app through `app/src/lib/format.ts`, a byte
  size in the package through `fmtBytes` of `@llama-webui/shared`.
- `@llama-webui/presets` stays pure and synchronous (`effect` and `@llama-webui/shared` only, `.ts` imports); an
  exported function of 2+ parameters is `dual` (`conventions.md`, `missingPipeableSignature`).
- Nothing new runs per keystroke: the value is computed on hover; the evaluation request is the existing one (300 ms).
- No value: without a model (no evaluation), in the import preview, for a run root or an expression reading one, inside
  a `where`/`map`/`sort by` body, for an expression the checker could not type.
- A value never comes from another draft's estimate: `around` is used only when the evaluation's source is the current
  draft; the machine is used whatever the source.
- No sort rules (object keys, JSX attributes stay in reading order).
- Before the PR: `pnpm lint`, `pnpm check` (0 `effect(` lines), `pnpm test` green.

## Review Focus

- The draft changed since the last evaluation: an expression that reads `estimate` shows "evaluating…" or no value,
  never the previous draft's estimate. Test in Task 4.
- A draft with an error on another line (mid-edit): a typed expression still gets its value. Test in Task 2.
- A refused `let gpus = 1` above `count(gpus)`: the value of `gpus` is the machine's cards, as the checker reads it, not
  `1`. Test in Task 2.
- A costly expression (nested `map` over `software.flags`): the hover stops at `LIMITS.steps` with the budget's
  message, no freeze. Test in Task 2.
- A large value (`software.flags`, `devices`): truncated with an ellipsis, not a tooltip the height of the screen. Test
  in Task 2.

---

### Task 1: The evaluation returns the context it used

**Files:**

- Modify: `packages/webui-shared/src/presets.ts` (`PresetEvaluation`; export the `EstimateView` schema)
- Modify: `app/server/tuning/recommend.ts` (`evaluatePreset`), `app/server/presets/http.ts` (evaluate handler)
- Modify: web fixtures that build a `PresetEvaluation` (`app/src/features/tuning/presets/editor.test.ts`, any other
  `pnpm check` names)
- Test: `app/server/tuning/recommend.test.ts`, `app/server/presets/http.test.ts`, `app/server/contract/golden.json`

**Interfaces:**

- Produces: `PresetEvaluation.machine: PresetMachine` (always set, also on a draft that does not compile) and
  `PresetEvaluation.around: EstimateView | null` (`estimateView(e)` of the estimate computed after the objective and the
  pins resolve, kept whatever the flags, variables, sweeps or refusals give; null otherwise). Each field with a
  description (`openapi.test.ts`).

- [ ] **Step 1: Write the failing tests**

In `recommend.test.ts`, `it('the evaluation keeps the machine and the estimate the flags failed around (#193)')`: with
the preset of the existing "what resolved is kept beside what did not" test (`flag "--alias" = 1 / (estimate.ctx -
estimate.ctx)`), assert `e.estimate` is null, `e.around` is not null and `e.around?.ctx` is a number, and
`e.machine` deep-equals `presetContext({ hw: input.hw, model: input.model, software: NO_SOFTWARE })`. Second case,
`pin t = count(gpus) - 99` (pins fail): `e.around` is null, `e.machine` set.

In `http.test.ts`, extend "evaluate answers the diagnostics of a source that does not compile, and nothing else" into a
new `it.effect('evaluate answers the machine of a source that does not compile (#193)')`: `e.machine.model.name` is
`'a.gguf'`, `e.around` is null.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm exec vitest run app/server/tuning/recommend.test.ts app/server/presets/http.test.ts -t '#193'`
Expected: FAIL (`machine`/`around` undefined; a type error in the editor is fine, vitest strips types).

- [ ] **Step 3: Implement**

Schema fields after `score`, `machine: PresetMachine` then `around: Schema.NullOr(EstimateView)` (declare
`PresetMachine` before `PresetEvaluation` if needed). `evaluatePreset` returns `machine: context` and
`around: estimateView(e)` from inside the `if` (a `let around: EstimateView | null = null`). The handler reads its
inputs before compiling (already the case) and builds `machine` with `presetContext({ hw, model, software })` for the
failed draft. Fix the web fixtures `pnpm check` reports.

- [ ] **Step 4: Run the tests, the OpenAPI test and regenerate the golden**

Run: `pnpm exec vitest run app/server/tuning/recommend.test.ts app/server/presets/http.test.ts packages/webui-shared/src/api/openapi.test.ts`
Expected: PASS.
Run: `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts` then `git diff --stat app/server/contract/golden.json` and read the diff: only the two `POST /api/tuning/preset-evaluation` cases gain `machine` and `around` (paths as `<home>`/`<tmp>`), nothing else moves.
Run: `pnpm check 2>&1 | tail -5` — Expected: no error, 0 `effect(` lines.

- [ ] **Step 5: Commit**

`git commit -m "feat: the preset evaluation returns the machine and the estimate it evaluated around (#193)"`

---

### Task 2: `valueAt` and `showValue` in the package

**Files:**

- Modify: `packages/webui-presets/src/eval.ts` (`Evaluator.result`, export `stageOf`)
- Create: `packages/webui-presets/src/value.ts`; export from `index.ts`
- Test: `packages/webui-presets/src/value.test.ts`, `packages/webui-presets/src/eval.test.ts`

**Interfaces:**

- Produces, in `eval.ts`:
  - `Evaluator.result: (e: Expr) => Result.Result<Value, Diagnostic>` — like `value`, without reporting; the budget's
    failure once it is spent.
  - `stageOf: { (expr: Expr): (program: Program) => Stage; (program: Program, expr: Expr): Stage }` — the stage of
    `expr` with the stages of the program's `let`s computed in order (the loop `evaluator` already runs, factored out).
- Produces, in `value.ts`:

```ts
/** What a hover shows of an expression's value on this machine. */
export type ValueAt =
  | { readonly _tag: 'Value'; readonly text: string; /** `fmtBytes` of a number named `…Bytes`. */ readonly bytes: Option.Option<string> }
  | { readonly _tag: 'Failed'; readonly message: string }
  /** It reads the estimate and none is usable. */
  | { readonly _tag: 'NeedsEstimate' };
export interface ValueContext {
  readonly machine: Stage1Context;
  readonly estimate: Option.Option<EstimateView>;
}
export const MAX_VALUE_CHARS = 400;
export const showValue: (value: Value, max?: number) => string;
export const valueAt: {
  (o: { readonly expr: Expr; readonly context: ValueContext }): (compiled: Compiled) => Option.Option<ValueAt>;
  (compiled: Compiled, o: { readonly expr: Expr; readonly context: ValueContext }): Option.Option<ValueAt>;
};
```

`valueAt` is none when `stageOf(expr)` is 3 (the run); `NeedsEstimate` when it is 2 and `estimate` is none; else it
builds `evaluator({ program, context, stage })` (context = machine, plus `estimate` when some; stage 2 with it, 1
without) over a program whose `let`s are only those the checker kept (a name in `compiled.letTypes`, the first `let` of
that name), and maps `result(expr)` to `Value` or `Failed` (the diagnostic's message). `showValue`: a number as
`String(n)` (non-integers through `Number(n.toPrecision(6))`), a string quoted with `\"` and `\\` escaped, a boolean,
`unknown` for null, a symbol by its name, a list `[a, b]`, a record `{ field: value, … }` (fields in the schema's
order); past `max` characters, cut and ended with `…`. `bytes` is set when the value is a number and `expr` is a `Name`
or a `Member` whose name ends in `Bytes`.

- [ ] **Step 1: Write the failing tests**

`value.test.ts`, with `CONTEXT` of `./testing/context.ts` split into `machine` (without `estimate`) and
`estimate: Option.some(CONTEXT.estimate)`; a helper compiles a source and takes the expression of the last statement:

- `it('a value of this machine, the lets before it read (#193)')`: `let n = count(gpus)` then `ub = n * 2` → `Value`
  text `String(CONTEXT.gpus.length * 2)`.
- `it('an expression that reads the estimate waits for one (#193)')`: `flag "-c" = estimate.ctx` with estimate none →
  `NeedsEstimate`; with it → text `'32768'`.
- `it('the run has no value (#193)')`: `score = tg * count(gpus)` → none for the whole score.
- `it('a failure is its message, a let it reads included (#193)')`: `let z = 1 / (count(gpus) - count(gpus))` then
  `ub = z` → `Failed` `'division by zero'`.
- `it('the lets the checker kept, not a refused one (#193)')`: `let gpus = 1` then `ub = count(gpus)` → text
  `String(CONTEXT.gpus.length)`.
- `it('an error on another line does not take the value away (#193)')`: `ub = count(gpus)` with a line `pin nope = 1`
  after it → `Value`.
- `it('the step budget stops a costly hover (#193)')`: an expression of nested `map`s over `software.flags` beyond
  `LIMITS.steps` → `Failed` whose message names `LIMITS.steps`.
- `it('a size in bytes also shows in GiB (#193)')`: `ub = ram.totalBytes` → `bytes` `Option.some('61.0 GiB')`.
- `it('values in the language syntax, truncated (#193)')`: `showValue` of `3`, `0.1 + 0.2` (`'0.3'`), `"a\"b"`, `true`,
  `null` (`'unknown'`), `sym('q8_0')` (`'q8_0'`), `[1, 2]` (`'[1, 2]'`), `{ a: 1, b: "x" }` (`'{ a: 1, b: "x" }'`), and a
  list of 1000 numbers: length `MAX_VALUE_CHARS`, ends with `…`.

`eval.test.ts`: `it('result evaluates without reporting (#193)')`: an evaluator's `result` of a failing expression is a
failure and `diagnostics` stays empty.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm exec vitest run packages/webui-presets/src/value.test.ts packages/webui-presets/src/eval.test.ts -t '#193'`
Expected: FAIL (`value.ts` missing).

- [ ] **Step 3: Implement** `Evaluator.result`, `stageOf`, `showValue`, `valueAt` as above.

- [ ] **Step 4: Run the presets project, types and lint**

Run: `pnpm exec vitest run --project presets` — Expected: PASS.
Run: `(cd packages/webui-presets && pnpm exec tsc)` and `pnpm exec oxlint -c packages/webui-presets/oxlint.config.ts packages/webui-presets` — Expected: no output, 0 `effect(`.

- [ ] **Step 5: Commit**

`git commit -m "feat: the value of a preset expression on this machine, in the language's syntax (#193)"`

---

### Task 3: `hoverAt` says which expression has the value

**Files:**

- Modify: `packages/webui-presets/src/hover.ts`
- Test: `packages/webui-presets/src/hover.test.ts`

**Interfaces:**

- Consumes: `Compiled.types`, `Compiled.names` (P1).
- Produces: `HoverInfo.expr: Option.Option<Expr>` — the expression whose value the hover shows, only when the checker
  typed it and it is not inside a pipe body:
  - a `let` name where bound, an objective's name, a `pin`/`sweep` field, a `flag`/`env` name: the statement's `expr`
    (none for a flag without value);
  - a builtin's name: the whole call; a field after `.`: the member; a `let` or root name read: that name; any other
    typed expression: itself;
  - a statement word, `it`, a field of the item, anything inside a `where`/`map`/`sort by` body: none (the pipe as a
    whole keeps its own).

`innermost` returns whether it went through a pipe's body, so `exprAt` knows.

- [ ] **Step 1: Write the failing test**

`it.each` named `'the expression a hover evaluates: %s (#193)'` over `[label, source with |, expected]` where expected
is the formatted expression (`formatExpr`) or `null`:

| label                | source                                    | expected                  |
| -------------------- | ----------------------------------------- | ------------------------- |
| a let where bound    | `preset "x"\nlet n                        | n = count(gpus)\nub = nn` | `count(gpus)`             |
| a let read           | `preset "x"\nlet nn = 1\nub = n           | n`                        | `nn`                      |
| a flag name          | `preset "x"\nflag "-o                     | t" = "a"`                 | `"a"`                     |
| a pin field          | `preset "x"\npin n                        | gl = 99`                  | `99`                      |
| a builtin            | `preset "x"\nub = cou                     | nt(gpus)`                 | `count(gpus)`             |
| a member             | `preset "x"\nub = model.blockC            | ount`                     | `model.blockCount`        |
| the whole pipe       | `preset "x"\nub = count(gpus whe          | re totalMib > 0)`         | `gpus where totalMib > 0` |
| inside a pipe body   | `preset "x"\nub = count(gpus where totalM | ib > 0)`                  | `null`                    |
| a statement word     | `preset "x"\np                            | in ngl = 99`              | `null`                    |
| a flag without value | `preset "x"\nflag "--ji                   | nja"`                     | `null`                    |
| untyped              | `preset "x"\nub = count(nop               | e)`                       | `null`                    |

(Adjust a row's cursor if `hoverAt` gives that place another title in P1; the expected expression stays.)

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm exec vitest run packages/webui-presets/src/hover.test.ts -t '#193'`
Expected: FAIL (`expr` undefined).

- [ ] **Step 3: Implement** `expr` in `Found`/`HoverInfo` as above.

- [ ] **Step 4: Run the presets project**

Run: `pnpm exec vitest run --project presets` — Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat: a preset hover names the expression whose value it shows (#193)"`

---

### Task 4: The value in the editor's hover

**Files:**

- Modify: `app/src/features/tuning/presets/presetCode.ts` (`presetHover`), `presetLanguage.ts` (render),
  `useEvaluation.ts` (the source evaluated), `PresetEditor.tsx`, `PresetCode.tsx` / `PresetCodeEditor.tsx` (prop
  `values`), `app/src/components/code/theme.ts` (`.cm-hover-value`, `.cm-hover-failed`)
- Test: `app/src/features/tuning/presets/presetCode.test.ts`

**Interfaces:**

- Consumes: `valueAt`, `ValueContext`, `HoverInfo.expr` (Tasks 2–3), `PresetEvaluation.machine`/`around` (Task 1).
- Produces:

```ts
/** What the last evaluation gives the hover: its machine, the estimate when it is of the current draft. */
export interface PresetValues {
  machine: PresetMachine;
  estimate: EstimateView | null;
  /** An evaluation is in flight: a value that waits for the estimate says so. */
  evaluating: boolean;
}
export type HoverValue =
  | { kind: 'value'; text: string; bytes: string | null }
  | { kind: 'failed'; message: string }
  | { kind: 'evaluating' };
// PresetHover gains `value: HoverValue | null`; presetHover gains a 5th parameter `values: PresetValues | null = null`
```

`NeedsEstimate` becomes `evaluating` when `values.evaluating`, else null. `useEvaluation` returns `source: string | null`
(the source of `evaluation`). `PresetEditor` builds `values` with `useMemo`: null without an evaluation;
`estimate: source === draft ? evaluation.around : null`. `PresetCodeEditor` keeps `values` in a ref updated by an
effect and passes a getter to `presetLanguage(readOnly, catalog, getValues)` (the extension is not rebuilt per
evaluation). The import preview passes nothing. The tooltip adds, under the title, `p.cm-hover-value`
"On this machine: " then the value in `<code>` (and ` (61.0 GiB)` when `bytes`), or the failure's message in
`.cm-hover-failed`, or "evaluating…".

- [ ] **Step 1: Write the failing tests**

In `presetCode.test.ts`, with a `PresetValues` built from the package's test context shape (a small literal machine is
fine, or import `CONTEXT` from `@llama-webui/presets/src/testing/context.ts` if the web project resolves it; else write
one device):

- `it('a hover shows the value on this machine (#193)')`: `ub = count(gpus)` hovered on `count` → `value` `{ kind:
  'value', text: '<n>', bytes: null }`.
- `it('no evaluation, no value (#193)')`: `values` null → `value` null.
- `it('an estimate of another draft is not used (#193)')`: `flag "-c" = estimate.ctx` with `estimate: null,
  evaluating: true` → `{ kind: 'evaluating' }`; `evaluating: false` → null; with an estimate → text of its `ctx`.
- `it('a failure shows its message (#193)')`: `ub = 1 / (count(gpus) - count(gpus))` → `{ kind: 'failed', message:
  'division by zero' }`.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm exec vitest run app/src/features/tuning/presets/presetCode.test.ts -t '#193'`
Expected: FAIL (`value` undefined).

- [ ] **Step 3: Implement** the adapter, the render, the hook's `source`, the wiring.

- [ ] **Step 4: Run the web project, types, lint, build test**

Run: `pnpm exec vitest run --project web` and `(cd app && pnpm exec tsc)` and `pnpm exec oxlint -c app/src/oxlint.config.ts app/src` — Expected: PASS, no output.
Run: `pnpm exec vitest run app/server/build.test.ts` — Expected: PASS ("no page loads the code editor with it (#189)":
`PresetEditor` must not import `presetLanguage.ts`).

- [ ] **Step 5: Check by hand in Chrome** (`LLAMA_WEBUI_HOST=0.0.0.0 pnpm dev`, `http://192.168.0.20:7860/tuning`, a
      model selected, a custom preset): hover `count(gpus)`, a `let` chain that builds a `-ot` value (hover the flag name:
      the final string), `estimate.ctx` right after typing (evaluating…, then a value on the next hover), a division by
      zero, `ram.totalBytes` (GiB), a pipe body (no value), a shipped preset (values too), the import preview (no value),
      light and dark. Discard test edits.

- [ ] **Step 6: Commit**

`git commit -m "feat: hovering a preset expression shows its value on this machine (#193)"`

---

### Task 5: Docs, verification, PR

**Files:**

- Modify: `site/content/docs/guides/presets.mdx` (the hover paragraph: "On this machine", when there is none, evaluating…),
  `site/content/developers/presets.mdx` (`value.ts` row, `valueAt`, `showValue`, `stageOf`, `Evaluator.result`,
  `HoverInfo.expr`, the tests), `site/content/developers/frontend.mdx` (`presetHover` values, `PresetValues`, the ref),
  `site/content/developers/server/tuning.mdx` (`evaluatePreset` returns `machine` and `around`), and any other row
  of the "Keep the docs in sync" table of `site/content/developers/contributing/workflow.mdx` the diff touches.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Verify**

Run: `pnpm lint`, `pnpm check 2>&1 | grep -c 'effect('`, `pnpm test` — Expected: exit 0, `0`, all green.

- [ ] **Step 3: Commit, push, PR**

`git commit -m "docs: values on this machine in the preset hover (#193)"`, `git push -u origin feat/preset-values`,
`gh pr create --base feat/preset-hover` (body: what P2 adds, the API change, stacked on #194, "Part of #193"), then
`gh project item-add 8 --owner SharkEzz --url <pr>`.
