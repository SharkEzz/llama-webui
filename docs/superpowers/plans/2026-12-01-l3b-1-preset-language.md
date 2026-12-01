# L3b, part 1: the rest of the preset language — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `@llama-webui/presets` reads the whole language of the design: unknown values, list operations, the memory
helpers, the `software` root, the statements `pin`, `flag` and `env`, and a score that reads the machine, the model
and two more figures of a run. Nothing changes on screen: the five shipped presets resolve and rank as before.

**Architecture:** The package stays pure and synchronous. The checker gains an optional type and the scope of a list
operation, and now tells what a preset reads and emits; the evaluator gains a step budget and evaluates a `let` whose
failure only counts when the `let` is read. A sweep's snapshot still stores a score that reads the run only: the parts
of the score that read the machine or the model are evaluated when the sweep is created and written into it as
values. The server feeds the new context fields (PCIe link and peer-to-peer of a card, the llama.cpp build and its
flags, the model's attention shape) and the two new run figures.

**Tech Stack:** TypeScript on Node ≥ 26.13, Effect (`Schema`, `Result`, `Option`, `Array`, `String`, `Order`,
`Predicate`, `dual`), Vitest with `@effect/vitest`, pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-11-30-tuning-presets-design.md`, section "L3" (it carries the decisions of
2026-12-01 this plan implements).

**Lots:** L3b is one pull request, stacked on `feat/preset-language` (PR #181), written as two plans on the branch
`feat/custom-presets`. This plan is **part 1**, the language. **Part 2**, custom presets (the table, `PresetsApi`, the
picker, the editor as a panel over the Tuning page, the allow-list, file import and export, a preset's pins, flags
and variables applied to the estimate, the sweep and the created profile, the user guide), is written once part 1 is
implemented, and is listed at the end.

## Global Constraints

- Read `app/node_modules/effect/CLAUDE.md` completely and `docs/superpowers/poc-effect/conventions.md` before writing
  code. The Effect language service is blocking, warnings included: `pnpm check 2>&1 | grep -c 'effect('` gives 0.
- The package depends on `effect` and `@llama-webui/shared` only, runs in the browser and in Node (no `node:*` outside
  its tests), and does no work at module load. `webui-shared` never imports it. No new third-party dependency.
- Every function of the package is total: any input text gives diagnostics, never a throw, never a stack overflow.
- **Parity**: `app/server/tuning/parity.golden.json` is not touched, and `UPDATE_PARITY=1` is never used. The five
  shipped presets keep their sources, and a snapshot stored before this lot ranks its runs as before.
- **Contract golden**: `app/server/contract/golden.json` changes only where a schema of this plan changes the OpenAPI
  document (`BenchDevice`, `Diagnostic`, `PresetSnapshot`'s description). Regenerate it with
  `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts` and read the diff: no reply changes.
- Each task that adds syntax adds it to `randomSyntax` (`packages/webui-presets/src/testing/generate.ts`), so the two
  properties of `properties.test.ts` (nothing throws, `format` then `parse` is the identity) cover it; `everything`
  of that file calls each new resolution of this plan.
- A reference program (`src/testdata/{syntax,check,resolve}/`) is added for each new construct. An existing
  `*.expected.json` changes only to gain a warning of Task 1 or a key a task adds; no existing error changes.
- Nothing is built for part 2 ahead of time, with one exception this plan owns: `resolvePins`, `resolveEmits` and
  `Compiled.reads`, `emits` and `dynamic` are the package's deliverable here, called by the app in part 2.
- Every number a schema of the shared package sends is `Schema.Finite` or `Schema.Int`.
- English for messages, comments, test names, commits. A test that pins an issue's behaviour ends with `(#176)`.
- No sorting of object keys, members or attributes beyond what oxfmt does. Line width 120.
- A test port is never 7860, 7861 or 8080. No test starts a real `llama-server` or touches the GPUs.
- Before each commit: `pnpm lint`, `pnpm check`. Before handing the branch back: `pnpm lint`, `pnpm check`,
  `pnpm test`, `pnpm site:build`, `pnpm --dir site check-links`, all green.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Nothing is pushed.

## Decisions this plan adds

The first three are the user's (2026-12-01); the others are this plan's calls, to correct at its review.

1. **The score reads the machine and the model**, frozen when the sweep is created, and two more figures of the run:
   `vramPeakMib` (the sum of the cards' peaks, unknown when no card is read) and `draftAcceptPct` (unknown without
   speculative decoding). It never reads `estimate`.
2. **A `let` is evaluated when it is read**: one that fails and is only read behind an `if` that does not take it
   fails nothing.
3. **The editor is a panel over the Tuning page** (part 2).
4. **`when`**: `pin`, `flag`, `env` and `sweep` take an optional guard at the end of the line
   (`pin sm = tensor when count(gpus) > 1`). Without it there is no way not to emit a flag that takes a value.
5. **Inside `where`, `map` and `sort by`**, `it` is the item, and the fields of an item that is a record are read by
   their bare name (`gpus where totalMib >= 16000`). A field hides a `let` or a root of the same name there, with a
   warning.
6. **`??` binds loosely, as in JavaScript**: below `or`, above the list operations. `pcieGen ?? 3 >= 4` is then a
   type error, never a silent surprise; `(pcieGen ?? 3) >= 4` is the way to write it.
7. **No narrowing**: `known(x)` gives a boolean, and `??` is the only way to use a value that may be unknown.
   `first(list)` is unknown on an empty list, and a field read through an unknown record is unknown.
8. **A flag's or a variable's value is a number or a string**; a flag's and a variable's name is a literal string. A
   preset refuses the flags a profile refuses, those a parameter covers (`pin` sets them) and `-c`.
9. **"dynamic"** means: the objective, a pin, a flag or a variable reads the context. A sweep always reads the
   estimate, so it does not count.
10. **A diagnostic has a severity.** Three warnings exist: a `let` nothing reads, `??` or `known` on a value that is
    never unknown, and a field that hides a `let` or a root.
11. **The step budget is 100000 per resolution and per scored run.**

## Review Focus

1. **A sweep stored before this lot, and runs without the new figures.** A snapshot whose score is
   `0.6 * pp + 0.4 * tg`, and runs with `vramPeak: []` and `draftAcceptPct: null`, rank exactly as before
   (Task 8, step 1).
2. **A machine whose cards the monitor does not read, or without a card.** `pcieGen`, `pcieWidth` and `p2p` are
   unknown on every device, `first(gpus)` is unknown, `sum([])` is 0, `all([])` is true: a preset written for two
   NVIDIA cards resolves instead of failing (Task 2 step 1, Task 3 step 1).
3. **A frozen part of the score too long or of a kind the score cannot keep.** A list of 1024 strings read by the
   score, or a device, gives a diagnostic when the preset is compiled or the sweep created, never a truncated or
   unreadable score (Task 8, steps 1 and 3).
4. **A binary whose `--version` or `--help` cannot be read.** `software.build` and `software.commit` are unknown,
   `software.flags` is empty, `has(…)` and `versionAtLeast(…)` are false, and the estimate still answers
   (Task 6, steps 1 and 3).
5. **A control character in a flag's or a variable's value**, written in the source or read from the context (a
   model's name comes from its GGUF): a diagnostic, not a spawn that throws later (Task 7, step 1).

---

### Task 1: A diagnostic has a severity

**Files:**

- Modify: `packages/webui-shared/src/presets.ts` (`Diagnostic`)
- Modify: `packages/webui-presets/src/{lexer,parser,checker,eval,builtins,resolve,score}.ts` (every diagnostic built)
- Modify: `packages/webui-presets/src/testing/sources.ts`, `src/checker.test.ts`, `src/resolve.test.ts`
- Test: `packages/webui-presets/src/checker.test.ts`

**Interfaces:**

- Produces: `Diagnostic` gains `severity: Schema.Literals(['error', 'warning'])`. `Compiled.ok` is "no diagnostic of
  severity `error`". A `Failure` of `resolve.ts` holds errors only. In a `*.expected.json`, an error stays
  `[line, column, message]` and a warning is `[line, column, message, "warning"]`.
- Produces: the warning `NAME is never read`, at the name of a `let` that no statement and no later `let` reads.

- [ ] **Step 1: Write the failing tests** in `checker.test.ts`

```ts
it('a let nothing reads is a warning, and the preset still resolves (#176)', () => {
  const p = compile('preset "x"\nlet a = 1\nlet b = 2\nub = b');
  assert.deepStrictEqual(p.diagnostics, [
    { message: 'a is never read', severity: 'warning', line: 2, column: 5, length: 1 },
  ]);
  assert.isTrue(p.ok);
  assert.isTrue(Result.isSuccess(resolveObjective({ preset: p, context: CONTEXT })));
});
it('an error carries its severity (#176)', () => {
  assert.strictEqual(compile('preset "x"\nub = "a"').diagnostics[0]?.severity, 'error');
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run packages/webui-presets/src/checker.test.ts` — FAIL (no `severity`).
- [ ] **Step 3: Implement.** One helper per module already builds a diagnostic from a span and a message (`at`,
      `failAt`, `diagnostic`, `report`): each sets `severity: 'error'`. In the checker, a warning goes through its own
      function, which does not set `State.failed` (one error per statement still holds; a statement may carry a warning
      and nothing else). The unused `let`s are found once every statement is checked.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets` — PASS, the reference programs' expected files updated
      where a `let` is never read.
- [ ] **Step 5: Commit** `feat: A preset's diagnostic has a severity, and a let nothing reads is a warning (#176)`

---

### Task 2: Unknown values, `first`, and the PCIe link and peer-to-peer of a card

**Files:**

- Modify: `packages/webui-presets/src/{types,values,ast,lexer,parser,format,checker,eval,signatures,builtins,context}.ts`
- Modify: `packages/webui-presets/src/testing/{context,generate}.ts`
- Create: `packages/webui-presets/src/testdata/check/unknown.preset` (+ `.expected.json`),
  `src/testdata/resolve/unknown.preset` (+ `.expected.json`)
- Modify: `packages/webui-shared/src/bench.ts` (`BenchDevice`)
- Modify: `app/server/tuning/match.ts` (`withLiveMemory` becomes `withLive`), `TuningHardware.ts`, `presetContext.ts`
- Test: `packages/webui-presets/src/{checker,eval,context}.test.ts`, `app/server/tuning/{match,presetContext}.test.ts`

**Interfaces:**

- Produces (`types.ts`): `Type` gains `{ _tag: 'Optional'; of: Type }` (never nested: an optional of an optional is
  that optional) and `optional(of: Type): Type`. `accepts(expected, actual)`: an optional accepts its type and itself;
  no other type accepts an optional. `join(T, T?)` is `T?`. `show` gives `a number that may be unknown`.
- Produces (`values.ts`): `Value` gains `null`, the unknown value.
- Produces (`ast.ts`): `BinaryOp` gains `'??'`.
- Produces (`signatures.ts`): a signature's result may depend on its first list (`first`).
- Produces (`context.ts`): `typeOfSchema` reads `Schema.NullOr(X)` as `optional(X)`. A device gains
  `pcieGen: Schema.NullOr(Schema.Finite)`, `pcieWidth: Schema.NullOr(Schema.Finite)` and
  `p2p: Schema.NullOr(Schema.Boolean)`.
- Produces (`bench.ts`): `BenchDevice` gains `pcieGen`, `pcieWidth` (`Schema.optionalKey(Schema.Finite)`) and `p2p`
  (`Schema.optionalKey(Schema.Boolean)`): missing means unknown.
- Produces (`match.ts`): `withLive(devices, gpus)` (same dual form as `withLiveMemory`, which it replaces): the live
  memory as today, and on a matched card `pcieGen` and `pcieWidth` when the sample's are numbers, `p2p` when the
  sample has at least one peer (true when every peer's status is `ok`).

**Rules:**

| Where                              | Rule                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Grammar                            | `a ?? b`, right associative, looser than `or` and tighter than `if` (and than the list operations of Task 3). `??` is a token of the lexer.                              |
| `a ?? b`                           | `b` is checked against the type under `a`'s optional; the result is that type, optional again when `b` is. At run time: `a` unless it is unknown, then `b`.              |
| `known(x)`                         | A builtin of one value of any type: true unless `x` is unknown.                                                                                                          |
| `first(list)`                      | A builtin of any list: the item's type, optional; unknown when the list is empty.                                                                                        |
| `x.field` on an optional record    | The field's type, optional. At run time: unknown when `x` is.                                                                                                            |
| An optional where a type is wanted | The error `EXPR may be unknown: give it a value with ?? or test it with known` (EXPR: `formatExpr`), in place of the type mismatch. This includes `==`, `!=` and `if`.   |
| `??` or `known` on a known value   | The warning `?? has no effect: EXPR is always known` (`known has no effect: …`). The expression keeps its type.                                                          |
| `formatExpr`                       | `??` has its own strength between `if` and `or`: `(a ?? 0) + 1` keeps its parentheses, `a ?? b ?? c` has none.                                                           |
| Test context                       | In `testing/context.ts`: `CUDA0` has `pcieGen: 5, pcieWidth: 16, p2p: true`, `CUDA1` has `pcieGen: 4, pcieWidth: 8, p2p: true`, every other device has the three `null`. |

- [ ] **Step 1: Write the failing tests**

`eval.test.ts` gains two helpers the later tasks reuse: `value(expr, context = CONTEXT)`, the value `evaluate`
gives for `parseExpr(expr)` on that context (with the scope the file's tests already build), and `failure(expr)`, the
message of its failure.

```ts
// eval.test.ts
it.each([
  ['first(gpus).pcieGen ?? 3', 5],
  ['first(gpus).p2p ?? false', true],
  ['known(first(gpus).pcieWidth)', true],
  ['first(devices).id ?? "none"', 'CUDA0'],
])('%s on the development machine (#176)', (expr, expected) => assert.deepStrictEqual(value(expr), expected));
it.each([
  ['first(gpus).pcieGen ?? 3', 3],
  ['known(first(gpus))', false],
  ['first(gpus).pcieGen ?? first(gpus).pcieWidth ?? 1', 1],
])('%s without a card (#176)', (expr, expected) => assert.deepStrictEqual(value(expr, NO_GPU), expected));

// checker.test.ts — the one diagnostic of `preset "x"` plus the line
it.each([
  ['ub = first(gpus).pcieGen', 'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known', 'error'],
  ['placement = if first(gpus).p2p then wide else auto', 'first(gpus).p2p may be unknown: give it a value with ?? or test it with known', 'error'],
  ['ub = if first(gpus).pcieGen == 4 then 1 else 2', 'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known', 'error'],
  ['ub = -first(gpus).pcieGen', 'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known', 'error'],
  ['ub = first(gpus).pcieGen ?? "a"', 'expected a number', 'error'],
  ['ub = first(gpus).nope ?? 1', 'first(gpus) has no field nope', 'error'],
  ['let a = 1 ?? 2\nub = a', '?? has no effect: 1 is always known', 'warning'],
  ['let k = known(cpu.model)\nplacement = if k then wide else auto', 'known has no effect: cpu.model is always known', 'warning'],
])('%s', (line, message, severity) => {
  const d = compile(`preset "x"\n${line}`).diagnostics;
  assert.deepStrictEqual(Arr.map(d, (x) => [x.message, x.severity]), [[message, severity]]);
});

// context.test.ts
it('a field that may be null is optional, and a device has its link and its peer-to-peer (#176)', () => {
  const context = typeOfSchema(PresetContext.ast);
  const device = /* the record under context.fields.gpus (a list) */;
  assert.deepStrictEqual(device.fields.pcieGen, { _tag: 'Optional', of: { _tag: 'Number' } });
  assert.deepStrictEqual(device.fields.pcieWidth, { _tag: 'Optional', of: { _tag: 'Number' } });
  assert.deepStrictEqual(device.fields.p2p, { _tag: 'Optional', of: { _tag: 'Boolean' } });
});

// match.test.ts — with the file's existing device and sample builders
it('a matched card takes its PCIe link and its peer-to-peer from the monitor (#176)', () => {
  // sample of CUDA0: pcieGen 4, pcieWidth 16, p2p [{ busId: other, status: 'ok' }]
  // sample of CUDA1: pcieGen null, no pcieWidth key, p2p [{ busId: other, status: 'topology' }]
  // a third device the monitor does not read
  const [a, b, c] = withLive(devices, gpus);
  assert.deepStrictEqual([a?.pcieGen, a?.pcieWidth, a?.p2p], [4, 16, true]);
  assert.deepStrictEqual([b?.pcieGen, b?.pcieWidth, b?.p2p], [undefined, undefined, false]);
  assert.deepStrictEqual([c?.pcieGen, c?.pcieWidth, c?.p2p], [undefined, undefined, undefined]);
  // a sample without peers (a single card) leaves p2p out
});

// presetContext.test.ts
it('a device the monitor does not read has an unknown link and peer-to-peer (#176)', () => {
  // hw with one device carrying pcieGen 4, pcieWidth 8, p2p true, and one without the keys
  assert.deepStrictEqual(Arr.map(context.devices, (d) => [d.pcieGen, d.pcieWidth, d.p2p]), [[4, 8, true], [null, null, null]]);
});

```

`testdata/check/unknown.preset` and `testdata/resolve/unknown.preset` hold these cases as one program each.

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets app/server/tuning` — FAIL.
- [ ] **Step 3: Implement** the rules above. The checker's `check` reports the "may be unknown" message when the
      actual type is an optional whose inner type the target accepts, and the plain mismatch otherwise.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets app/server/tuning` — PASS. `pnpm check` — clean.
- [ ] **Step 5: Regenerate the contract golden** (see Global Constraints) and read its diff: `BenchDevice` only.
- [ ] **Step 6: Commit** `feat: A preset reads values that may be unknown, and a card's PCIe link and peer-to-peer (#176)`

---

### Task 3: `where`, `map`, `sort by`, `sum`, `any`, `all`, `range` and the step budget

**Files:**

- Modify: `packages/webui-presets/src/{ast,parser,format,checker,eval,signatures,builtins,limits,resolve,score}.ts`
- Modify: `packages/webui-presets/src/testing/generate.ts`, `src/properties.test.ts`
- Create: `src/testdata/syntax/lists.preset`, `src/testdata/check/list-operations.preset` (+ `.expected.json`),
  `src/testdata/resolve/list-operations.preset` (+ `.expected.json`)
- Test: `packages/webui-presets/src/{parser,format,checker,eval,resolve}.test.ts`

**Interfaces:**

- Produces (`ast.ts`): `KEYWORDS` gains `where`, `map`, `sort`, `by`, `it`.
  `Pipe { _tag: 'Pipe'; op: 'where' | 'map' | 'sortBy'; list: Expr; body: Expr; span: Span; opSpan: Span }` and
  `It { _tag: 'It'; span: Span }` join `Expr`.
- Produces (`limits.ts`): `LIMITS.steps = 100_000`.
- Produces (`eval.ts`): `Scope` gains `item?: Value` and `steps: Steps`, with
  `interface Steps { left: number }` and `steps = (): Steps => ({ left: LIMITS.steps })`. Each node evaluated takes
  one step, and a builtin one more per item of the lists it reads or builds; at zero the evaluation fails with
  `the preset takes more than 100000 steps to evaluate` at that node. One `Steps` serves one call of `resolveObjective`, `resolveSpace` or `snapshot`, and one run of a `ScoreFn`; once
  it is spent, the resolution stops and fails with that one diagnostic (and those found before it).

**Rules:**

| Where        | Rule                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Grammar      | `LIST where BODY`, `LIST map BODY`, `LIST sort by BODY`: left associative, looser than `??`, tighter than `if`; `BODY` is a `??`-level expression (an `if` there takes parentheses). Loosest to tightest: `if`; these; `??`; `or`; `and`; `not`; comparisons; `+ -`; `* / %`; unary `-`; `.field` and calls. |
| Scope        | In `BODY`, `it` is the item. When the item is a record, a bare name that is one of its fields reads the field, before any `let`, root or symbol. An inner operation's `it` and fields hide the outer one's.                                                                                                  |
| `it`         | Outside a body: the error `it is the item of where, map and sort by: there is none here`.                                                                                                                                                                                                                    |
| Shadowing    | A field read by its bare name while a `let` or a root has that name: the warning `NAME is the item's field here, not the let of line N` (`…, not the root NAME` for a root), once per statement.                                                                                                             |
| `where`      | `BODY` is a boolean; the result has the list's type. Keeps the items whose body is true, in order.                                                                                                                                                                                                           |
| `map`        | The result is a list of the body's type, capped like any list (`LIMITS.listLength`).                                                                                                                                                                                                                         |
| `sort by`    | `BODY` is a number or a string; the result has the list's type. Ascending, stable; strings by code unit.                                                                                                                                                                                                     |
| `[]`         | Each operation on `[]` gives `[]`; its body is still checked, with an item of no field.                                                                                                                                                                                                                      |
| `sum(list)`  | A list of numbers; 0 when empty; a result that is not finite is the existing diagnostic.                                                                                                                                                                                                                     |
| `any`, `all` | A list of booleans; `any([])` is false, `all([])` is true.                                                                                                                                                                                                                                                   |
| `range(a,b)` | The whole numbers from `a` to `b`, both included; `[]` when `b < a`. Errors, at the call: `range takes whole numbers`, `range gives more than 1024 values`.                                                                                                                                                  |
| Stages       | An operation reads what its list and its body read.                                                                                                                                                                                                                                                          |
| `formatExpr` | `gpus where totalMib >= 16000 map freeMib` has no parentheses; a body that is an `if` or an operation has them.                                                                                                                                                                                              |

- [ ] **Step 1: Write the failing tests**

`eval.test.ts`, values of one expression on `CONTEXT` (three cards: `CUDA0` 15933 MiB, `CUDA1` 15941, `Vulkan3`
16304; see Task 2 for their link fields), then on `NO_GPU`:

```ts
it.each([
  ['count(gpus where totalMib >= 16000)', 1],
  ['sum(gpus map freeMib)', 48178],
  ['(gpus sort by totalMib) map id', ['CUDA0', 'CUDA1', 'Vulkan3']],
  ['first(gpus sort by -totalMib).id ?? "none"', 'Vulkan3'],
  ['gpus where backend == "CUDA" map it.pcieWidth ?? 0', [16, 8]],
  ['first(gpus).pcieGen ?? 3', 5],
  ['first(gpus where backend == "Vulkan").pcieGen ?? 3', 3],
  ['all(gpus map p2p ?? false)', false],
  ['any(gpus map known(pcieGen))', true],
  ['known(first(gpus where false))', false],
  ['range(1, 4) map it * it', [1, 4, 9, 16]],
  ['range(3, 1)', []],
  ['count(gpus where count(gpus where totalMib > it.totalMib) == 0)', 3], // the inner `it` is the inner item
])('%s on the development machine (#176)', (expr, expected) => assert.deepStrictEqual(value(expr), expected));

it.each([
  ['known(first(gpus))', false],
  ['sum(gpus map freeMib)', 0],
  ['all(gpus map p2p ?? false)', true],
  ['any(gpus map known(pcieGen))', false],
])('%s without a card (#176)', (expr, expected) => assert.deepStrictEqual(value(expr, NO_GPU), expected));

it.each([
  ['range(1, 2000)', 'range gives more than 1024 values'],
  ['range(1.5, 3)', 'range takes whole numbers'],
  ['sum(range(1, 1000) map sum(range(1, 1000) map it))', 'the preset takes more than 100000 steps to evaluate'],
])('%s fails with a diagnostic (#176)', (expr, message) => assert.strictEqual(failure(expr), message));
```

`checker.test.ts`, one diagnostic per source (`preset "x"` plus the line):

```ts
it.each([
  ['ub = it', 'it is the item of where, map and sort by: there is none here', 'error'],
  ['ub = count(gpus where totalMib)', 'expected a boolean', 'error'],
  ['ub = count(gpus sort by p2p ?? false)', 'expected a number or a string', 'error'],
  ['ub = sum(gpus map pcieGen)', 'sum: expected a list of numbers', 'error'],
  ['ub = count(gpus where pcieGen == 4)', 'pcieGen may be unknown: give it a value with ?? or test it with known', 'error'],
  ['let name = "a"\nub = count(gpus where name == "a")', "name is the item's field here, not the let of line 2", 'warning'],
])('%s', (line, message, severity) => {
  const d = compile(`preset "x"\n${line}`).diagnostics;
  assert.deepStrictEqual(Arr.map(d, (x) => [x.message, x.severity]), [[message, severity]]);
});
```

No field of the context is named like a root today: the root wording of the shadowing warning is tested on the
function that words it.

`format.test.ts`: `format(parse(s).program) === s` for
`let a = gpus where totalMib >= 16000 map freeMib`, `let b = gpus map (if p2p ?? false then 1 else 0)`,
`let c = gpus sort by -totalMib map id` (and `let c = (gpus sort by -totalMib) map id` formats to it: the operations
are left associative) and `let d = gpus map (devices where id == "x")`.

`resolve.test.ts`:

```ts
it('a preset that asks too much of the evaluator fails with one diagnostic (#176)', () => {
  const p = compile('preset "x"\nlet n = sum(range(1, 1000) map sum(range(1, 1000) map it))\nub = n\nctxMin = n');
  const r = resolveObjective({ preset: p, context: CONTEXT });
  assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => d.message) : [], [
    'the preset takes more than 100000 steps to evaluate',
  ]);
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets` — FAIL.
- [ ] **Step 3: Implement** the grammar, the scope (checker and evaluator alike), the builtins and the budget.
      The parser's `leftAssoc` shape serves the three operations; `sort` must be followed by `by`
      (`expected by after sort`). `randomSyntax` generates operations, `it`, `??` and the new builtins.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets` — PASS, the two properties included.
- [ ] **Step 5: Commit** `feat: A preset filters, maps and sorts lists, within a step budget (#176)`

---

### Task 4: A `let` is evaluated when it is read

**Files:**

- Modify: `packages/webui-presets/src/eval.ts` (`Scope.lets`), `src/resolve.ts` (`evaluator`)
- Create: `src/testdata/resolve/lazy-let.preset` (+ `.expected.json`)
- Test: `packages/webui-presets/src/resolve.test.ts`

**Interfaces:**

- Produces (`eval.ts`): `Scope.lets: ReadonlyMap<string, Result.Result<Value, Diagnostic>>`. Reading a `let` that
  failed fails with that `let`'s own diagnostic (at the expression that failed in it).
- Behaviour (`resolve.ts`): the `let`s of a stage are still evaluated once, in order (a chain of 2000 `let`s never
  recurses), but a failure is kept instead of reported: it is reported, once, when a statement that is evaluated
  reads the `let`, directly or through other `let`s. The step budget is the exception: spending it always fails the
  resolution (Task 3).

- [ ] **Step 1: Write the failing tests** in `resolve.test.ts`

```ts
it('a let that fails behind a branch not taken fails nothing (#176)', () => {
  const p = compile('preset "x"\nlet share = 48000 / count(gpus)\nub = if count(gpus) == 0 then 512 else share');
  assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: NO_GPU })).ub, 512);
  assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: CONTEXT })).ub, 16000);
});
it('a let that fails is reported once, at its own expression, when two statements read it (#176)', () => {
  const p = compile('preset "x"\nlet share = 48000 / count(gpus)\nlet twice = share * 2\nub = share\nctxMin = twice');
  const r = resolveObjective({ preset: p, context: NO_GPU });
  assert.deepStrictEqual(
    Result.isFailure(r) ? Arr.map(r.failure, (d) => [d.line, d.column, d.message]) : [],
    [[2, 19, 'division by zero']],
  );
});
```

and a third: with `let unused = 1 / 0` added to the first source, both contexts resolve the same `ub` (the `let`
only gives its warning of Task 1).

- [ ] **Step 2: Run** `pnpm exec vitest run packages/webui-presets/src/resolve.test.ts` — FAIL (the first test
      reports `division by zero` on `NO_GPU`).
- [ ] **Step 3: Implement.** The diagnostics of a resolution are deduplicated by place and message.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets` — PASS, the 2000-`let` test of L3a included.
- [ ] **Step 5: Commit** `feat: A let that fails only counts when a preset reads it (#176)`

---

### Task 5: The memory helpers move to the shared package; `kvBytes` and `computeBytes`

**Files:**

- Create: `packages/webui-shared/src/memory.ts`, `packages/webui-shared/src/memory.test.ts`
- Modify: `packages/webui-shared/src/index.ts` (export)
- Modify: `app/server/tuning/memory.ts` (keeps `recurrentBytes`, `marginBytes`, `budgetBytes`), `memory.test.ts`,
  and every importer of what moves (`estimate.ts`, `placement.ts`, their tests)
- Modify: `packages/webui-presets/src/{context,signatures,builtins}.ts`, `src/testing/context.ts`
- Modify: `app/server/tuning/presetContext.ts` (+ test)
- Test: `packages/webui-shared/src/memory.test.ts`, `packages/webui-presets/src/eval.test.ts`

**Interfaces:**

- Produces (`memory.ts`), moved without a change of behaviour, their tests with them:
  `KV_BYTES`, `KvTypes`, `holdsKv`, `KvLayer`, `kvLayerBytes`, `computeBytes`. They take a structural model instead
  of the server's `ModelInfo`:

```ts
export interface KvModel {
  readonly arch: string;
  readonly blockCount: number;
  readonly nextnLayers: number;
  readonly recurrent: boolean;
  readonly fullAttentionInterval: number | null;
  readonly slidingWindow: number | null;
  readonly swaPattern: number | null;
  readonly headCount: number;
  readonly headCountKv: ReadonlyArray<number>;
  readonly keyLength: number;
  readonly valueLength: number;
}
/** The KV cache of every layer at `ctx` tokens. */
export const kvBytes: {
  (at: { readonly ctx: number; readonly kv: KvTypes }): (m: KvModel) => number;
  (m: KvModel, at: { readonly ctx: number; readonly kv: KvTypes }): number;
};
export const computeBytes: /* dual */ (m: { readonly embeddingLength: number; readonly vocabSize: number }, ub: number) => number;
```

- Produces (`context.ts`): `model` gains `headCount`, `keyLength`, `valueLength` (`Schema.Finite`),
  `headCountKv: Schema.Array(Schema.Finite)`, and `fullAttentionInterval`, `slidingWindow`, `swaPattern`
  (`Schema.NullOr(Schema.Finite)`). `presetContext` copies them from the model.
- Produces (builtins, stage 1, read `model`): `kvBytes(ctx, type)` — `ctx` a whole number from 0 to 16777216
  (`kvBytes: expected a context from 0 to 16777216` otherwise), `type` one of `CACHE_TYPES` as a symbol, K and V of
  that type; `computeBytes(ub)` — `ub` a whole number from 1 to 65536 (`computeBytes: expected a micro-batch from 1 to
  65536`).
- Test context: `CONTEXT.model` gains `headCount: 32, headCountKv: [4], keyLength: 128, valueLength: 128,
  fullAttentionInterval: null, slidingWindow: null, swaPattern: null` (with `blockCount: 48`, `embeddingLength: 2048`,
  `vocabSize: 151936` already there).

- [ ] **Step 1: Write the failing tests**

`memory.test.ts` (shared): the moved tests, plus

```ts
it('the KV cache of a model is the sum of its layers (#176)', () => {
  // 48 layers × 4 heads × (128 × 2 + 128 × 2) bytes × 8192 tokens
  assert.strictEqual(kvBytes(MODEL, { ctx: 8192, kv: { k: 'f16', v: 'f16' } }), 48 * 4 * 512 * 8192);
  assert.strictEqual(
    kvBytes(MODEL, { ctx: 8192, kv: { k: 'f16', v: 'f16' } }),
    Arr.reduce(Arr.range(0, 47), 0, (n, layer) => n + kvLayerBytes(MODEL, { layer, ctx: 8192, kv: { k: 'f16', v: 'f16' } })),
  );
});
```

`eval.test.ts` (presets), on `CONTEXT`:

```ts
it.each([
  ['kvBytes(8192, f16)', 48 * 4 * 512 * 8192],
  ['kvBytes(8192, q8_0) < kvBytes(8192, f16)', true],
  ['computeBytes(512)', 512 * (2048 * 4 + 151936 * 4) + 256 * 1024 * 1024],
  ['model.slidingWindow ?? 0', 0],
])('%s (#176)', (expr, expected) => assert.deepStrictEqual(value(expr), expected));
it.each([
  ['kvBytes(-1, f16)', 'kvBytes: expected a context from 0 to 16777216'],
  ['computeBytes(0)', 'computeBytes: expected a micro-batch from 1 to 65536'],
])('%s fails with a diagnostic (#176)', (expr, message) => assert.strictEqual(failure(expr), message));
```

and in `checker.test.ts`: `ub = kvBytes(8192, wide)` gives `kvBytes: expected` followed by the ten cache types as
`show` writes them (`f32, f16, … or q5_1`). `MODEL` of `memory.test.ts` has the attention shape of `CONTEXT.model`
below.

- [ ] **Step 2: Run** `pnpm exec vitest run packages/webui-shared/src/memory.test.ts packages/webui-presets` — FAIL.
- [ ] **Step 3: Move and implement.** No re-export from the server's `memory.ts`: each importer takes the helper from
      `@llama-webui/shared`.
- [ ] **Step 4: Run** `pnpm exec vitest run --project shared --project presets app/server/tuning` — PASS,
      `parity.test.ts` included. `pnpm check` — clean.
- [ ] **Step 5: Commit** `refactor: The KV and compute-buffer sizes live in the shared package, and a preset reads them (#176)`

---

### Task 6: The `software` root, `has` and `versionAtLeast`

**Files:**

- Modify: `packages/webui-presets/src/{context,signatures,builtins,eval}.ts`, `src/testing/context.ts`
- Create: `app/server/tuning/software.ts`, `app/server/tuning/software.test.ts`
- Modify: `app/server/tuning/{inputs,presetContext,recommend,http}.ts`, `app/server/bench/http.ts` (+ their tests)
- Test: `packages/webui-presets/src/{eval,checker}.test.ts`, `app/server/tuning/{software,presetContext}.test.ts`

**Interfaces:**

- Produces (`context.ts`): the root `software`, stage 1:
  `{ build: Schema.NullOr(Schema.Finite), commit: Schema.NullOr(Schema.String), backends: Schema.Array(Schema.String),
  flags: Schema.Array(Schema.String), version: Schema.String }` — llama.cpp's build number and commit, the distinct
  backends of the devices in their order, every name of every flag of the binary's `--help`, llama-webui's version.
- Produces (builtins, stage 1, read `software`): `has(flag)` — a string; true when `software.flags` holds it.
  `versionAtLeast(build)` — a number; true when `software.build` is known and at least `build`.
- Produces (`software.ts`):

```ts
/** What the server reads of the configured llama.cpp. */
export interface SoftwareInfo {
  readonly build: number | null;
  readonly commit: string | null;
  readonly flags: ReadonlyArray<string>;
}
/** The build of the `binary` setting (`BenchHardware.build`) and the flags of its `--help` (`Flags.catalog`); what cannot be read is unknown, or empty. */
export const readSoftware: Effect.Effect<SoftwareInfo, never, SettingsRepo | BenchHardware | Flags>;
/** “b12119 (6f1e65437)” as its build and commit. */
export const parseBuild: (version: string | null) => Pick<SoftwareInfo, 'build' | 'commit'>;
```

- Produces: `loadTuningInputs` also gives `software: SoftwareInfo`; `presetContext({ hw, model, software })`;
  `RecommendInput` and `shippedSnapshot` carry `software`. The version is `VERSION` of `app/server/config/AppInfo.ts`.
- Test context: `CONTEXT.software = { build: 12119, commit: '6f1e65437', backends: ['CUDA', 'Vulkan', 'BLAS'],
  flags: ['--jinja', '-fa', '--flash-attn', '--numa'], version: '1.0.0' }`.

- [ ] **Step 1: Write the failing tests**

```ts
// eval.test.ts
it.each([
  ['has("--jinja")', true],
  ['has("--nope")', false],
  ['versionAtLeast(12000)', true],
  ['versionAtLeast(12120)', false],
  ['contains(software.backends, "CUDA")', true],
  ['software.build ?? 0', 12119],
])('%s (#176)', (expr, expected) => assert.deepStrictEqual(value(expr), expected));
it('a binary that cannot be read has no flag and no build (#176)', () => {
  const blind = { ...CONTEXT, software: { ...CONTEXT.software, build: null, commit: null, flags: [] } };
  assert.deepStrictEqual([value('has("--jinja")', blind), value('versionAtLeast(1)', blind)], [false, false]);
});

// software.test.ts
it('reads a build and its commit, or neither (#176)', () => {
  assert.deepStrictEqual(parseBuild('b12119 (6f1e65437)'), { build: 12119, commit: '6f1e65437' });
  assert.deepStrictEqual(parseBuild(null), { build: null, commit: null });
  assert.deepStrictEqual(parseBuild('unknown'), { build: null, commit: null });
});
```

and, in `software.test.ts` with the test services (`ServicesTest`): `readSoftware` equals what
`BenchHardware.build` (through `parseBuild`) and `Flags.catalog` (every name) give for the `binary` setting, read in
the same test; with the setting on a path that does not exist, it is `{ build: null, commit: null, flags: [] }`. In
`http.test.ts`, with that same missing binary, the estimate handler still answers an estimate.

In `checker.test.ts`: `ub = if has("--jinja") then 512 else 1024` has no diagnostic (a builtin that reads `software`
is stage 1), and `ub = has(1)` gives `has: expected a string`.

- [ ] **Step 2: Run** the test files — FAIL.
- [ ] **Step 3: Implement.** `readSoftware` never fails: `FlagsUnavailable` gives `[]`.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets app/server/tuning app/server/bench` — PASS.
      `pnpm check` — clean.
- [ ] **Step 5: Commit** `feat: A preset reads the llama.cpp build, its backends and its flags (#176)`

---

### Task 7: `pin`, `flag`, `env` and `when`; what a preset reads and emits

**Files:**

- Modify: `packages/webui-presets/src/{ast,parser,format,checker,targets,resolve,index}.ts`
- Modify: `packages/webui-presets/src/testing/generate.ts`, `src/properties.test.ts`
- Create: `src/testdata/syntax/pins.preset`, `src/testdata/check/pins.preset` (+ `.expected.json`),
  `src/testdata/resolve/pins.preset` (+ `.expected.json`)
- Test: `packages/webui-presets/src/{parser,format,checker,resolve}.test.ts`

**Interfaces:**

- Produces (`ast.ts`): `KEYWORDS` gains `pin`, `flag`, `env`, `when`. Statements:

```ts
export interface PinStatement { readonly _tag: 'Pin'; readonly field: string; readonly fieldSpan: Span; readonly expr: Expr; readonly when: Expr | null; readonly span: Span }
export interface FlagStatement { readonly _tag: 'Flag'; readonly name: string; readonly nameSpan: Span; readonly expr: Expr | null; readonly when: Expr | null; readonly span: Span }
export interface EnvStatement { readonly _tag: 'Env'; readonly name: string; readonly nameSpan: Span; readonly expr: Expr; readonly when: Expr | null; readonly span: Span }
// SweepStatement gains `readonly when: Expr | null`
```

- Produces (`targets.ts`): `PIN_TARGETS: Readonly<Record<keyof BenchParams, Target>>` — `FIELD_TARGETS`, with `ngl`
  also taking `all` and `auto`.
- Produces (`checker.ts`): `Compiled` gains

```ts
/** The roots the preset reads, in the order of the context, then of the run. */
readonly reads: ReadonlyArray<string>;
/** What its statements set, each list in source order. */
readonly emits: {
  readonly pins: ReadonlyArray<string>;
  readonly flags: ReadonlyArray<string>;
  readonly env: ReadonlyArray<string>;
  readonly sweeps: ReadonlyArray<string>;
};
/** The objective, a pin, a flag or a variable reads the context. */
readonly dynamic: boolean;
```

`Annotation.reads` keeps the first read of each root (it kept the first of each stage).

- Produces (`resolve.ts`, exported by `index.ts`):

```ts
/** Stage 1: the parameters the preset pins, each decoded by its field of `BENCH_FIELDS`. */
export const resolvePins: (o: { readonly preset: Compiled; readonly context: Stage1Context }) => Result.Result<BenchParams, Failure>;
/** What a preset adds to the command line and to the environment. */
export interface Emits { readonly flags: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }
/** Stage 2: the flags as arguments, in source order (`['--jinja', '--numa', 'distribute']`), and the variables. */
export const resolveEmits: (o: { readonly preset: Compiled; readonly context: PresetContext }) => Result.Result<Emits, Failure>;
```

**Rules:**

| Where       | Rule                                                                                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grammar     | `pin FIELD = EXPR`, `flag "NAME"`, `flag "NAME" = EXPR`, `env "NAME" = EXPR`, and `sweep` as before; each may end with `when EXPR`.                                                                                                                                                   |
| Stages      | `pin` and its `when`: stage 1 (`pin is set before the estimate: …`, as an objective). `flag`, `env`, `sweep` and their `when`: stage 2 (`flag is set before the run: …`).                                                                                                             |
| `when`      | A boolean. False: the statement sets nothing (a `sweep` adds no dimension).                                                                                                                                                                                                           |
| `pin`       | `FIELD` is a field of `BenchParams` (`unknown field “x”`), written once (`pin sm is already set on line N`), checked against `PIN_TARGETS`, its value decoded by `BENCH_FIELDS[FIELD]` (`FIELD: <the schema's message>`, as `resolveSpace` does).                                     |
| `flag` name | Matches `/^--?[A-Za-z0-9][A-Za-z0-9-]*$/` (`a flag is written as on the command line: "--jinja"`); `serverArgIssue(name)` of the shared package refuses it with its message; `-c` and `--ctx-size` are refused with `NAME: the context is set by ctxTarget and ctxMin`. Written once. |
| `env` name  | Matches `ENV_NAME` of the shared package (`invalid variable name “x”`). Written once.                                                                                                                                                                                                 |
| Values      | A flag's and a variable's value is a number or a string (`expected a number or a string`); a number is written by `String`. A value that holds a control character (`\u0000` to `\u001f`, `\u007f`) is the error `NAME: a value cannot hold a control character`, at resolution.      |
| `reads`     | The order is `devices gpus cpu ram model software estimate pp tg ctx vramPeakMib draftAcceptPct` (the last two exist from Task 8; add them there).                                                                                                                                    |
| `format`    | `pin sm = tensor when count(gpus) > 1`, `flag "--jinja"`, `flag "--numa" = "distribute" when cpu.numaNodes > 1`, `env "GGML_CUDA_P2P" = 1`.                                                                                                                                           |

- [ ] **Step 1: Write the failing tests**

```ts
// resolve.test.ts
const PINS = `preset "x"
pin sm = tensor when count(gpus) > 1
pin t = cpu.physicalCores
pin ngl = all when count(gpus) == 0
flag "--jinja" when has("--jinja")
flag "--numa" = "distribute" when cpu.numaNodes > 1
flag "--threads-batch" = cpu.logicalThreads
env "GGML_CUDA_P2P" = 1 when all(gpus where backend == "CUDA" map p2p ?? false)
env "NOTE" = model.arch
sweep ub = [512, 2048] when estimate.ok`;
it('a preset pins parameters and emits flags and variables, each under its guard (#176)', () => {
  const preset = compile(PINS);
  assert.deepStrictEqual(preset.diagnostics, []);
  assert.deepStrictEqual(Result.getOrThrow(resolvePins({ preset, context: CONTEXT })), { sm: 'tensor', t: 6 });
  assert.deepStrictEqual(Result.getOrThrow(resolveEmits({ preset, context: CONTEXT })), {
    flags: ['--jinja', '--threads-batch', '12'],
    env: { GGML_CUDA_P2P: '1', NOTE: 'qwen3moe' },
  });
  assert.deepStrictEqual(Result.getOrThrow(resolvePins({ preset, context: NO_GPU })), { t: 6, ngl: 'all' });
});
it('a sweep whose guard is false adds no dimension (#176)', () => {
  const preset = compile('preset "x"\nsweep ub = [512, 2048] when not estimate.ok');
  assert.deepStrictEqual(Result.getOrThrow(resolveSpace({ preset, context: CONTEXT })), {});
});
it('a pinned value is held to the rules of its field (#176)', () => {
  const r = resolvePins({ preset: compile('preset "x"\npin t = 0'), context: CONTEXT });
  assert.match(Result.isFailure(r) ? (r.failure[0]?.message ?? '') : '', /^t: /);
});
it('a value with a control character is refused, written or read from the model (#176)', () => {
  const odd = { ...CONTEXT, model: { ...CONTEXT.model, name: 'a\u0000b' } };
  const preset = compile('preset "x"\nflag "--alias" = "a\u0000b"\nenv "NOTE" = model.name');
  const r = resolveEmits({ preset, context: odd });
  assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => d.message) : [], [
    '--alias: a value cannot hold a control character',
    'NOTE: a value cannot hold a control character',
  ]);
});

// checker.test.ts
it('a preset tells what it reads and emits, and whether it is dynamic (#176)', () => {
  const p = compile(PINS);
  assert.deepStrictEqual(p.reads, ['gpus', 'cpu', 'model', 'software', 'estimate']);
  assert.deepStrictEqual(p.emits, {
    pins: ['sm', 't', 'ngl'],
    flags: ['--jinja', '--numa', '--threads-batch'],
    env: ['GGML_CUDA_P2P', 'NOTE'],
    sweeps: ['ub'],
  });
  assert.isTrue(p.dynamic);
  for (const b of builtinPresets()) assert.isFalse(b.compiled.dynamic, b.id);
  assert.deepStrictEqual(builtinPreset('chat').compiled.reads, ['gpus', 'estimate', 'tg']);
});
it.each([
  ['pin x = 1', 'unknown field “x”'],
  ['pin sm = 4', 'expected none, layer, row or tensor'],
  ['pin t = estimate.t', 'pin is set before the estimate: it cannot read estimate'],
  ['pin t = 4 when estimate.ok', 'pin is set before the estimate: it cannot read estimate'],
  ['flag "--jinja" = true', 'expected a number or a string'],
  ['flag "jinja"', 'a flag is written as on the command line: "--jinja"'],
  ['flag "-c" = 4096', '-c: the context is set by ctxTarget and ctxMin'],
  ['flag "--port" = 1', '--port is managed by llama-webui (use the profile fields)'],
  ['flag "-ngl" = 99', '-ngl: use the -ngl field'],
  ['env "1A" = 1', 'invalid variable name “1A”'],
  ['env "A" = tg', 'env is set before the run: it cannot read tg'],
  ['flag "--a"\nflag "--a"', 'flag --a is already set on line 2'],
  ['pin t = 4 when 1', 'expected a boolean'],
])('%s', (line, message) => assert.strictEqual(compile(`preset "x"\n${line}`).diagnostics[0]?.message, message));
```

`format.test.ts` and `testdata/syntax/pins.preset`: the four lines of the `format` rule round-trip.

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets` — FAIL.
- [ ] **Step 3: Implement.** A line's expression now ends at `when` or at the end of the line; the guard is the last
      expression of the line.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets` — PASS, the two properties included.
- [ ] **Step 5: Commit** `feat: A preset pins parameters and emits flags and variables, each under an optional guard (#176)`

---

### Task 8: The score reads the machine, the model and two more figures of a run

**Files:**

- Modify: `packages/webui-shared/src/sweep.ts` (`ScoreOptions`, `scoreOf`, `rankRuns`), `src/presets.ts`
  (`PresetSnapshot`'s description), `src/sweep.test.ts`
- Modify: `packages/webui-presets/src/{context,eval,checker,score,resolve}.ts`
- Create: `packages/webui-presets/src/inline.ts` (the size and the writing out of `let`s, moved from `score.ts`, which
  the checker now reads too: no import cycle)
- Create: `src/testdata/check/score-machine.preset` (+ `.expected.json`), `src/testdata/resolve/score-machine.preset`
  (+ `.expected.json`)
- Modify: `app/server/bench/BenchRunner.ts`, `app/src/features/tuning/RankingTable.tsx` and any other caller of
  `scoreOf` or `rankRuns` (types only: they already pass whole runs)
- Test: `packages/webui-presets/src/{checker,score,resolve}.test.ts`, `packages/webui-shared/src/sweep.test.ts`

**Interfaces:**

- Produces (`sweep.ts`):

```ts
/** What a score reads of a run. */
export interface ScoredRun {
  readonly pp: number;
  readonly tg: number;
  readonly ctx: number;
  /** The sum of the cards' peaks; null when no card was read. */
  readonly vramPeakMib: number | null;
  /** Null without speculative decoding. */
  readonly draftAcceptPct: number | null;
}
export interface ScoreOptions { readonly score: (run: ScoredRun) => number | null; readonly ctx: number }
// scoreOf takes Pick<BenchRun, 'status' | 'pp' | 'tg' | 'vramPeak' | 'draftAcceptPct'>
```

The noise band of `rankRuns` degrades `pp` and `tg` and keeps the two new figures.

- Produces (`eval.ts`): `RunView` is `ScoredRun`. `context.ts`: the run's roots are `pp`, `tg`, `ctx` (numbers),
  `vramPeakMib` and `draftAcceptPct` (optional numbers), stage 3.
- Produces (`score.ts`):

```ts
/** The score as a source that reads the run only: its `let`s written out, what it reads of the machine and the model replaced by its value on `context`. */
export const scoreSource: (o: { readonly program: Program; readonly context: Stage1Context }) => Result.Result<string, Diagnostic>;
```

`snapshot` passes its context to it. `scoreFn` and `checkRunExpr` accept the five roots of the run and nothing else.

**Rules:**

| Where               | Rule                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stages              | The score reads stage 1 and the run. Reading `estimate`: `the score cannot read the estimate: <reason>`.                                                                                                                                                                                                                                                                        |
| Frozen parts        | A _frozen part_ is a largest sub-expression of the score, `let`s followed, that reads no root of the run. Its type must be a number, a boolean, a string, a symbol or a list of those, else: `the score cannot keep <show(type)> for the ranking: reduce it to a number first (count, sum, first…)`, at the part (at the `let`'s name in the score when it lies in a `let`).    |
| The exception       | The left side of `??` and the argument of `known` may be a frozen part of an optional of those types.                                                                                                                                                                                                                                                                           |
| Builtins of stage 1 | A call of a builtin that reads the context (`kvBytes`, `has`…) with an argument that reads the run: `NAME reads <root>: in the score it cannot take a value of the run`.                                                                                                                                                                                                        |
| Writing the score   | Top down, on the score with its `let`s written out, with one step budget: a part that reads no root of the run becomes its value; an `if` whose condition reads none becomes its branch; `and`/`or` whose left side reads none and decides becomes that boolean, else its right side; `??` whose left side reads none becomes that value, or its right side when it is unknown. |
| Values as source    | A number (negative: under a unary minus), `true`/`false`, a quoted string, a symbol as its word, a list of those.                                                                                                                                                                                                                                                               |
| Failures            | A frozen part that fails (a division by zero, the budget) fails the snapshot with its diagnostic. The limits of L3a still hold on the result (65536 characters, the depth, reading back).                                                                                                                                                                                       |

- [ ] **Step 1: Write the failing tests**

```ts
// resolve.test.ts
const score = (source: string, context = CONTEXT) =>
  Result.getOrThrow(snapshot({ id: 'x', preset: compile(`preset "x"\n${source}`), context })).score;
it.each([
  ['score = tg * count(gpus)', 'tg * 3'],
  ['let vram = sum(gpus map freeMib)\nscore = tg + vram / 1000', 'tg + 48.178'],
  ['score = if count(gpus) > 1 then tg else pp', 'tg'],
  ['score = tg * (first(gpus).pcieGen ?? 3)', 'tg * 5'],
  ['score = (first(gpus where backend == "Vulkan").pcieGen ?? tg) + pp', 'tg + pp'],
  ['score = if has("--jinja") and tg > 10 then tg else pp', 'if tg > 10 then tg else pp'],
  ['score = tg - (vramPeakMib ?? 0) / 1024', 'tg - (vramPeakMib ?? 0) / 1024'],
  ['score = tg * (1 + (draftAcceptPct ?? 0) / 100)', 'tg * (1 + (draftAcceptPct ?? 0) / 100)'],
  ['score = if contains(gpus map backend, "CUDA") then tg else pp', 'tg'],
  ['score = tg - count(devices) + -1 * count(gpus)', 'tg - 7 + -3'],
])('%s is kept as %s (#176)', (source, expected) => assert.strictEqual(score(source), expected));
it('the machine is frozen when the snapshot is taken (#176)', () => {
  assert.strictEqual(score('score = tg * count(gpus)', NO_GPU), 'tg * 0');
});
it('a frozen part that fails fails the snapshot (#176)', () => {
  const r = snapshot({ id: 'x', preset: compile('preset "x"\nscore = tg / (1 / count(gpus))'), context: NO_GPU });
  assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => d.message) : [], ['division by zero']);
});
it('a frozen list too long for a score fails the snapshot instead of cutting it (#176)', () => {
  // 1024 strings of 80 characters: more than 65536 characters once written
  const p = compile(`preset "x"\nlet names = range(1, 1024) map "${'n'.repeat(80)}"\nscore = tg + count(names where it == cpu.model and tg > 0)`);
  const r = snapshot({ id: 'x', preset: p, context: CONTEXT });
  assert.match(Result.isFailure(r) ? (r.failure[0]?.message ?? '') : '', /longer than 65536 characters/);
});

// checker.test.ts
it.each([
  ['score = tg + estimate.ctx', 'the score cannot read the estimate: it cannot read estimate'],
  ['score = sum(gpus map freeMib * tg)', 'the score cannot keep a list for the ranking: reduce it to a number first (count, sum, first…)'],
  ['let big = gpus where totalMib > 16000\nscore = sum(big map totalMib * tg)', 'the score cannot keep a list for the ranking: reduce it to a number first (count, sum, first…)'],
  ['score = tg - kvBytes(ctx, f16) / gib(1)', 'kvBytes reads model: in the score it cannot take a value of the run'],
  ['score = tg + vramPeakMib', 'vramPeakMib may be unknown: give it a value with ?? or test it with known'],
])('%s', (line, message) => assert.strictEqual(compile(`preset "x"\n${line}`).diagnostics[0]?.message, message));
it('a score that reads the machine through numbers has no diagnostic (#176)', () => {
  assert.deepStrictEqual(compile('preset "x"\nlet big = gpus where totalMib > 16000\nscore = tg * count(big)').diagnostics, []);
});

// score.test.ts
it('a score reads the peak of VRAM and the draft acceptance, each unknown on some runs (#176)', () => {
  const fn = scoreFn('tg - (vramPeakMib ?? 0) / 1024 + (draftAcceptPct ?? 0)');
  assert.strictEqual(fn({ pp: 1000, tg: 50, ctx: 8192, vramPeakMib: 2048, draftAcceptPct: 10 }), 58);
  assert.strictEqual(fn({ pp: 1000, tg: 50, ctx: 8192, vramPeakMib: null, draftAcceptPct: null }), 50);
  assert.isNull(scoreFn('tg * count(gpus)')({ pp: 1, tg: 1, ctx: 1, vramPeakMib: null, draftAcceptPct: null }));
});

// sweep.test.ts (shared), with the file's run builder
it('a run gives the score the sum of its cards and its draft acceptance (#176)', () => {
  const seen: Array<ScoredRun> = [];
  const options = { score: (r: ScoredRun) => (seen.push(r), r.tg), ctx: 8192 };
  scoreOf(run({ vramPeak: [{ key: 'a', name: 'A', mib: 1000 }, { key: 'b', name: 'B', mib: 500 }], draftAcceptPct: 42 }), options);
  scoreOf(run({ vramPeak: [], draftAcceptPct: null }), options);
  assert.deepStrictEqual(Arr.map(seen, (r) => [r.vramPeakMib, r.draftAcceptPct]), [[1500, 42], [null, null]]);
});
it('a snapshot written before the new figures ranks as before (#176)', () => {
  // the ranking test of this file for `0.6 * pp + 0.4 * tg`, its runs given `vramPeak: []` and `draftAcceptPct: null`:
  // same order, same ties, same scores as its existing expectation
});
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project presets --project shared` — FAIL.
- [ ] **Step 3: Implement** the rules. The checker finds the frozen parts from the annotations it already computes
      for each expression (kept by node as it goes) and follows a `let` that reads the run into its expression, once per
      `let`: no expression is typed twice, nothing is written out to check.
- [ ] **Step 4: Run** `pnpm exec vitest run --project presets --project shared app/server/tuning app/server/bench
  app/src/features/tuning` — PASS, `parity.test.ts` and `builtinPresets.test.ts` included (the five shipped
      snapshots keep their scores: `tg`, `0.6 * pp + 0.4 * tg`, `ctx * 1000000 + tg`). `pnpm check` — clean.
- [ ] **Step 5: Regenerate the contract golden** and read its diff: `PresetSnapshot`'s description only.
- [ ] **Step 6: Commit** `feat: A preset's score reads the machine and the model, frozen in the sweep, and a run's VRAM peak and draft acceptance (#176)`

---

### Task 9: Docs

**Files:**

- Modify: `site/content/developers/presets.mdx` — the statements (`pin`, `flag`, `env`, `when`), the expressions
  (`??`, `where`, `map`, `sort by`, `it`, the precedence list of Task 3), the builtins of Tasks 2 to 6 with their
  types, the stage table (`software` at stage 1; the score reads stage 1 and the run), the context (the device's
  three fields, the model's seven, `software`, the run's five roots), unknown values, the limits (the step budget),
  the severity and the three warnings, the snapshot (what is frozen and how it is written), `reads`, `emits` and
  `dynamic`.
- Modify: `site/content/developers/shared.mdx` — `memory.ts`, `BenchDevice`'s three fields, `Diagnostic.severity`,
  `ScoredRun`.
- Modify: `site/content/developers/server/tuning.mdx` — `withLive`, `readSoftware`, what `presetContext` now takes.
- Modify: `CLAUDE.md`, section "Packages": the snapshot's score is "réécrit sans ses `let`, la machine et le modèle
  figés à la création du sweep".

- [ ] **Step 1: Write the pages.** Each example of `presets.mdx` is a source that compiles without an error on
      `CONTEXT`: add them to `src/testdata/syntax/` when they are not there, so the existing test reads them.
- [ ] **Step 2: Run** `pnpm site:build && pnpm --dir site check-links` — green.
- [ ] **Step 3: Run** `pnpm lint && pnpm check && pnpm test` — green; `git diff feat/preset-language --stat --
  app/server/tuning/parity.golden.json` — empty.
- [ ] **Step 4: Commit** `docs: The whole preset language, and what a sweep freezes of its score (#176)`

---

## Out of this plan (L3b, part 2)

Custom presets, in the same pull request, with their own plan: the `tuning_presets` table and migration `0019`;
`PresetsApi` (`context` and `evaluate` included) and `ResolvedPreset`; a preset's pins applied to the estimate (under
the user's), its flags and variables to the sweep and to the created profile (the user's win); the picker's badges,
Edit and Duplicate; `PresetEditor` as a panel over the Tuning page; the allow-list and file import and export with
their review step; the user guide of the language; the Tuning screenshots and the landing page's Tuning screen.
