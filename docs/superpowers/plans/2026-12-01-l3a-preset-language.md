# L3a: the base of the preset language and the shipped presets written in it — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new package `@llama-webui/presets` holds the base of the preset language (parse, check, evaluate, format),
the five shipped presets become programs in it, and the estimator, the suggested search space and the ranking of a
sweep all run through it, with results strictly equal to today's. Nothing changes on screen.

**Architecture:** The package is pure and synchronous: a source text becomes a checked program, then resolutions give
the objective (before the estimate), the search space (after it) and a snapshot whose score only reads a run. The
server resolves a preset around `estimate()`, which now takes an objective instead of a preset id, and stores a
snapshot in each sweep; `rankRuns` takes the score as a function, compiled from the snapshot by the server and by the
web. A parity test, committed before anything else, freezes today's estimates, suggested spaces and rankings in a
golden file that the rewrite must leave untouched.

**Tech Stack:** TypeScript on Node ≥ 26.13, Effect (`Schema`, `Result`, `Option`, `Array`, `String`, `Order`,
`Predicate`, `dual`), Vitest with `@effect/vitest`, pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-11-30-tuning-presets-design.md`, section "L3" (it carries the split below).

**Lots:** L3 ships in two pull requests. This plan is **L3a**: a small language, built to be extended, that covers what
the five shipped presets need. **L3b** completes the language and adds custom presets; it is listed at the end and has
its own plan, written after L3a is merged.

## Global Constraints

- Read `app/node_modules/effect/CLAUDE.md` completely and `docs/superpowers/poc-effect/conventions.md` before writing
  code. The Effect language service is blocking, warnings included: `pnpm check 2>&1 | grep -c 'effect('` gives 0. The
  new package gets **no override** in `tsconfig.effect.json`: it follows the server's rules (Effect's `Array`, `String`
  and `Record` helpers, `dual` or one options object for an exported function of two or more parameters).
- The package depends on `effect` (`catalog:`) and `@llama-webui/shared` (`workspace:*`) only. `webui-shared` never
  imports it. No new third-party dependency.
- The package runs in the browser and in Node: no `node:*` outside its tests, no state or work at module load
  (`"sideEffects": false`; a table built from the sources is built on first use).
- Every function of the package is total: any input text gives diagnostics, never a throw. A diagnostic carries a
  1-based `line` and `column` and a `length`.
- Nothing is built for L3b ahead of time: no statement, operator, builtin, context field or schema that no test of
  this plan exercises.
- Every number a schema of the shared package sends is `Schema.Finite` or `Schema.Int`.
- English for messages, comments, test names, commits. A test that pins an issue's behaviour ends with `(#176)`.
- No sorting of object keys, members or attributes beyond what oxfmt does. Line width 120.
- A test port is never 7860, 7861 or 8080. No test starts a real `llama-server` or touches the GPUs.
- Before each commit: `pnpm lint`, `pnpm check`. Before the pull request: `pnpm lint`, `pnpm check`, `pnpm test`,
  `pnpm site:build`, `pnpm --dir site check-links`, all green.
- The parity golden `app/server/tuning/parity.golden.json` is written once, in Task 1. No later commit touches it, and
  `UPDATE_PARITY=1` is never used after Task 1.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Decisions this plan adds

1. **The score reads the run only** (`pp`, `tg`, `ctx`, numbers, and the `let`s made of those). The snapshot's score
   is then the `score` expression with its `let`s inlined, with nothing to evaluate. Whether a score may read the
   machine is L3b's to decide.
2. **The old literal is read at the database only.** `StoredSweepSpec.preset` is always a snapshot; `SweepsRepo`
   accepts the old literal in `spec_json` and turns it into the frozen snapshot of `legacy.ts`. A reply never carries
   the literal.
3. **`role` and `budgetMib` are fields of a device**, not helpers.
4. **The context's types come from its Schema**: the checker's type environment is derived from `PresetContext.ast`.
5. **`Estimate` gains `space`**, the preset's search space around the recommendation; the web stops computing it.
6. **A score that fails on a run** (division by zero, a result that is not finite, a source that does not compile)
   leaves that run unranked, like a failed run. The noise band of `rankRuns` is clamped at zero.

## The language (reference for Tasks 2 to 5)

One statement per line, no continuation. `#` starts a comment. Blank lines are ignored. A line ending `\r\n`, tabs, a
leading byte order mark and a missing final newline are accepted.

```
program   := statement*
statement := 'preset' STRING | 'description' STRING
           | 'let' IDENT '=' expr
           | OBJECTIVE '=' expr                    # ctxTarget ctxMin kvPreferred ub placement ramOverflow
           | 'sweep' FIELD '=' expr                # FIELD: a key of BenchParams
           | 'score' '=' expr
expr      := 'if' expr 'then' expr 'else' expr | or
or        := and ('or' and)*          and := not ('and' not)*         not := 'not' not | compare
compare   := sum (('==' | '!=' | '<' | '<=' | '>' | '>=') sum)?
sum       := product (('+' | '-') product)*      product := unary (('*' | '/' | '%') unary)*
unary     := '-' unary | postfix                 postfix := primary ('.' IDENT)*
primary   := NUMBER | STRING | 'true' | 'false' | IDENT | IDENT '(' (expr (',' expr)*)? ')'
           | '(' expr ')' | '[' (expr (',' expr)*)? ']'
```

- `NUMBER`: digits, an optional fraction, an optional exponent (`1e6`, `1.5`, `1e+21`); no sign (unary minus).
  `STRING`: double quotes, escapes `\"` and `\\`, no newline. `IDENT`: `[A-Za-z_][A-Za-z0-9_]*`.
- **Names** resolve in this order: the `let`s above; the context's roots; otherwise the word is a **symbol** (`f16`,
  `wide`, `unlimited`), accepted only where the expected type lists it. A symbol nothing accepts is reported as
  `unknown name or value “gpuz”`.
- **Types**: number, boolean, string, symbol set, `list<T>`, record. `if` needs a boolean and two branches of one type
  (symbols join into a set, `[]` joins any list). `==` and `!=` compare two values of one scalar type; `<`…`>=` and
  arithmetic take numbers; `and`, `or`, `not` take booleans.
- **Statement targets**: `ctxTarget` an integer or `unlimited`; `ctxMin` an integer from 256 to 16777216, at most
  `ctxTarget`; `kvPreferred` `f16` or `q8_0`; `ub` an integer from 1 to 65536; `placement` `auto` or `wide`;
  `ramOverflow` `refuse` or `allow`. Missing: 32768, 8192, `q8_0`, 512, `auto`, `refuse`; a missing `score` is `tg`.
  `sweep FIELD` takes a list of the type of its `BenchParams` field; the evaluated values are decoded with
  `BENCH_FIELDS[FIELD]` and its message becomes the diagnostic. A `sweep` whose list is empty adds no dimension.
  `preset` is required. A statement written twice (the same objective or `sweep` field, two `score`, two `let` of one
  name, a `let` named like a root, a builtin or a keyword) is an error.
- **Stages**: a literal is stage 0; `devices gpus cpu ram model` stage 1; `estimate` stage 2; `pp tg ctx` stage 3; an
  expression has the highest stage it reads, a `let` the stage of its expression. The objective accepts stage ≤ 1,
  `sweep` stage ≤ 2, `score` stages 0 and 3 only (decision 1).
- **Context** (`PresetContext`, every memory size with its unit in its name):

| Root       | Fields                                                                                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devices`  | list of `{ id, name, backend: string; totalMib, freeMib, otherUsedMib, budgetMib: number; role: gpu \| duplicate \| integrated \| host }` (`otherUsedMib` 0 when unknown)                            |
| `gpus`     | the devices whose role is `gpu`, same order                                                                                                                                                          |
| `cpu`      | `{ model: string; physicalCores, logicalThreads, numaNodes: number; flags: list<string> }`                                                                                                           |
| `ram`      | `{ totalBytes, availableBytes: number }`                                                                                                                                                             |
| `model`    | `{ name, arch, quant: string; params, fileBytes, contextLength, blockCount, embeddingLength, vocabSize, expertCount, expertUsedCount, nextnLayers: number; moe, recurrent: boolean }`                |
| `estimate` | `{ ok: boolean; ctx, ncmoe, ub, t, b, ramOverflowBytes: number; kv: a cache type; dev: list<string>; verdict: fits \| tight \| no }` (a number 0 and `dev` `[]` when the flags do not set the field) |
| the run    | `pp`, `tg`, `ctx`: numbers                                                                                                                                                                           |

- **Builtins**: `count(list)`, `contains(list<T>, T)`, `min(a, b)`, `max(a, b)`, `round`, `floor`, `ceil`,
  `clamp(x, low, high)`, `gib(n)` and `mib(n)` (bytes), `around(n, step, span)` (`n - span`… `n + span` by `step`,
  negatives dropped, duplicates removed; `step` above 0), `deviceSets(current)` (Task 4; it reads `gpus`, stage 1).
- **Limits** (`LIMITS`): a source of at most 65536 characters, 64 levels of nesting, lists of at most 1024 values.
  Beyond a limit, a division or a modulo by zero, a number that is not finite: a diagnostic.

## Review Focus

1. **Pasted text**: `\r\n` line ends, tabs, a byte order mark, no final newline, non-ASCII in a string or a comment.
   The program means the same and a diagnostic's column still points at the right character (Task 2).
2. **A machine without a card**: no device at all, or only the host. The shipped presets resolve, the search space
   has no `dev` dimension, the estimate is the one of `master` (Tasks 5 and 6, and two cases of the parity).
3. **A stored score that fails**: a snapshot whose score does not compile, or divides by zero on one run. The page and
   `bestOf` show unranked runs and do not throw (Tasks 5 and 7).
4. **Hostile size**: a megabyte of text, ten thousand lines, a thousand nested parentheses, `around(0, 0.001, 1e9)`.
   A diagnostic within the limits, no stack overflow, no long pause (Tasks 2 and 4).
5. **Numbers out of range**: `1e400`, `ctxTarget = 32768.5`, `ctxMin = 0`, `ctxMin` above `ctxTarget`,
   `sweep ncmoe = [-1]`. A diagnostic on the statement, with the field's own message (Tasks 2 and 5).

---

### Task 1: The parity net, before any change

**Files:**

- Create: `app/server/testing/tuningCases.ts`, `app/server/tuning/parity.test.ts`,
  `app/server/tuning/parity.golden.json`
- Modify: `packages/webui-shared/src/tuning.ts` (receives `suggestedSpace`), `app/src/lib/tuning.ts` (imports it),
  the test that covers `suggestedSpace` today (moves with it)

**Interfaces:**

- Produces: `TUNING_CASES: ReadonlyArray<{ readonly name: string; readonly input: Omit<EstimateInput, 'preset'> }>`
  and `RANKING_RUNS: ReadonlyArray<BenchRun>` (`app/server/testing/tuningCases.ts`); `suggestedSpace(e, hw, preset)`
  exported unchanged from `@llama-webui/shared`; in `parity.test.ts`, the two local helpers
  `recommendation(input, preset): { estimate: unknown; space: unknown }` and
  `ranking(runs, preset, ctx): ReadonlyArray<{ id: number; score: number | null; rank: number | null; tie: boolean }>`
  that later tasks rewrite.

- [ ] **Step 1: Move `suggestedSpace`** from `app/src/lib/tuning.ts` to `packages/webui-shared/src/tuning.ts`, body
      unchanged, with its tests. Run `pnpm exec vitest run packages/webui-shared app/src/lib` → PASS.

- [ ] **Step 2: Write `TUNING_CASES`**: one case per `it` of `app/server/tuning/estimate.test.ts` that calls `run(…)`
      or `estimate(…)`, each call of that test being one case (name: the test's name, then `· 2`, `· 3` for its next
      calls), with the model, the hardware, `pinned`, `ctx`, `mmprojBytes` and `draftBytes` as written there (the
      preset the test passes is dropped). Add four cases the tests lack: `hw3()` with only `CUDA0` and `BLAS`, a
      dense model of 36 layers; `hw3()` with no device, the same model; `hw3()` with only `BLAS`, the same model;
      `hw3({ ramAvailableGiB: 8 })`, a MoE of 48 layers and 128 experts of `2.1 * GiB` per layer.

- [ ] **Step 3: Write `RANKING_RUNS`**: eight runs with ids 1 to 8, `kind: 'bench'`, built by a local helper from
      `(status, pp, tg)`: `ok 1000 50`, `ok 1005 49.5`, `ok 800 52`, `ok 1500 30`, `ok 990 50`, `ok 1000 50`,
      `failed null null`, `ok 0.1 0.1`.

- [ ] **Step 4: Write `parity.test.ts`**

```ts
const recommendation = (input: Omit<EstimateInput, 'preset'>, preset: PresetId) => {
  const e = estimate({ ...input, preset });
  return { estimate: e, space: suggestedSpace(e, input.hw, preset) };
};
const ranking = (runs: ReadonlyArray<BenchRun>, preset: PresetId, ctx: number) =>
  Arr.map(rankRuns(runs, { preset, ctx }), (r) => ({ id: r.run.id, score: r.score, rank: r.rank, tie: r.tie }));

describe('parity with the presets written in TypeScript (#176)', () => {
  it('every case gives the frozen estimate and search space under every preset', () => { /* … */ });
  it('the runs rank as frozen under every preset, at 8192 and at 131072 tokens', () => { /* … */ });
});
```

The first test builds `{ '<case> · <preset>': recommendation(…) }` over `TUNING_CASES` × `PRESET_IDS`, the second
`{ '<preset> · <ctx>': ranking(…) }` over `PRESET_IDS` × `[8192, 131072]`; both go through
`JSON.parse(JSON.stringify(…))` and are compared with `assert.deepStrictEqual` to the matching key of the golden
(`{ estimates, rankings }`). With `UPDATE_PARITY=1` the test writes the golden (2-space JSON) instead of comparing; a
missing golden fails with `run once with UPDATE_PARITY=1`.

- [ ] **Step 5: Write the golden and check it**

Run: `UPDATE_PARITY=1 pnpm exec vitest run app/server/tuning/parity.test.ts`, then the same without the variable.
Expected: PASS twice. Read the golden: the `big` entries of a MoE case hold `-ncmoe` rows ending in
`attention, norms and remaining experts on …`, the `agent` spaces hold `"ub": [512, 2048]`, the `context` rankings
hold scores above `8192000000`.

- [ ] **Step 6: Commit**

```bash
git add app/server/testing/tuningCases.ts app/server/tuning/parity.test.ts app/server/tuning/parity.golden.json packages/webui-shared/src app/src/lib
git commit -m "test: Freeze the estimates, search spaces and rankings of the five presets (#176)"
```

### Task 2: The package and the syntax layer

**Files:**

- Create: `packages/webui-presets/{package.json,tsconfig.json,oxlint.config.ts}`,
  `packages/webui-presets/src/{index.ts,limits.ts,ast.ts,lexer.ts,parser.ts,format.ts}` and their tests,
  `packages/webui-presets/src/testdata/syntax/*.preset`, `packages/webui-shared/src/presets.ts`
- Modify: `packages/webui-shared/src/index.ts`, `packages/webui-shared/oxlint.config.ts` (refuses
  `@llama-webui/presets` and the relative paths to it), `tsconfig.effect.json` (third override: `presets.ts`),
  `vitest.config.ts` (project `presets`: `packages/webui-presets/src/**/*.test.ts`), `scripts/profiling/affected.ts`
  (`{ path: 'packages/webui-presets/', moves: ['wire', 'pages', 'api'] }`), `app/package.json`
  (`"@llama-webui/presets": "workspace:*"`), `pnpm-lock.yaml`, `CLAUDE.md` ("Packages", "Type checking", the lint
  paragraph), `site/content/developers/contributing/conventions.mdx` (the lint table)

**Interfaces:**

- Produces, in `@llama-webui/shared` (`presets.ts`), each with its `identifier` and `description` annotations
  (`openapi.test.ts`):

```ts
export const Diagnostic = Schema.Struct({ message: Schema.String, line: Schema.Int, column: Schema.Int, length: Schema.Int });
export const Objective = Schema.Struct({
  ctxTarget: Schema.Union([Schema.Int, Schema.Literal('unlimited')]),
  ctxMin: Schema.Int,
  kvPreferred: Schema.Literals(['f16', 'q8_0']),
  ub: Schema.Int,
  placement: Schema.Literals(['auto', 'wide']),
  ramOverflow: Schema.Literals(['refuse', 'allow']),
});
/** What a sweep keeps of its preset: enough to name it, to plan its context and to rank its runs. */
export const PresetSnapshot = Schema.Struct({ id: Schema.String, name: Schema.String, ctxMin: Schema.Int, score: Schema.String });
```

- Produces, in `@llama-webui/presets`:

```ts
export const LIMITS: { sourceChars: 65536; depth: 64; listLength: 1024 };
export interface Span { readonly line: number; readonly column: number; readonly length: number }
export type Expr = /* Number | String | Boolean | Name | Call | Member | List | Unary | Binary | If, each with `_tag` and `span` */;
export type Statement = /* Preset | Description | Let | Objective | Sweep | Score, each with `_tag` and `span` */;
export interface Program { readonly statements: ReadonlyArray<Statement> }
export const parse: (source: string) => { readonly program: Program; readonly diagnostics: ReadonlyArray<Diagnostic> };
export const parseExpr: (source: string) => { readonly expr: Option.Option<Expr>; readonly diagnostics: ReadonlyArray<Diagnostic> };
export const format: (program: Program) => string;
export const formatExpr: (expr: Expr) => string;
```

- [ ] **Step 1: Set the package up** (`name` `@llama-webui/presets`, `private`, `"type": "module"`,
      `"sideEffects": false`, `exports` `"."` → `./src/index.ts`, script `typecheck` `tsc`; `tsconfig.json` extends
      `../../tsconfig.effect.json` with `types: ["node"]`, `erasableSyntaxOnly`, `include: ["src"]`;
      `oxlint.config.ts` extends `base` and `tests`, refuses `app`, `llamacppNode` and `nodeBuiltins`, and relaxes
      the last two for `**/*.test.ts`). Run `pnpm install`, `pnpm exec vitest run scripts/profiling/affected.test.ts`
      → PASS.

- [ ] **Step 2: Write the failing tests** (`parser.test.ts`, `format.test.ts`), with this example as `EXAMPLE`:

```
preset "Coding agent"
description "Long prompts on a machine with several cards"

let many = count(gpus) > 1

ctxTarget   = if many then 131072 else 32768   # a comment
kvPreferred = if ram.availableBytes > gib(48) then f16 else q8_0
ub          = 2048
sweep ncmoe = if estimate.ncmoe > 0 then around(estimate.ncmoe, 4, 8) else []
sweep ub    = [512, 2048]

score = 0.7 * pp + 0.3 * tg
```

```ts
it('reads the example without a diagnostic', () => {
  const { program, diagnostics } = parse(EXAMPLE);
  assert.deepStrictEqual(diagnostics, []);
  assert.deepStrictEqual(Arr.map(program.statements, (s) => s._tag),
    ['Preset', 'Description', 'Let', 'Objective', 'Objective', 'Objective', 'Sweep', 'Sweep', 'Score']);
});
it('a line that does not parse is reported and the next lines are still read', () => {
  const { program, diagnostics } = parse('preset "x"\nctxTarget = = 3\nub = 512\n');
  assert.deepStrictEqual(Arr.map(diagnostics, (d) => [d.line, d.column]), [[2, 13]]);
  assert.strictEqual(program.statements.length, 2);
});
it('keeps the parentheses that precedence and associativity need, and only those', () => {
  assert.strictEqual(formatExpr(expr('1 - (2 - 3) * -4')), '1 - (2 - 3) * -4');
  assert.strictEqual(formatExpr(expr('(1 * 2) + (3)')), '1 * 2 + 3');
  assert.strictEqual(formatExpr(expr('not (a and b) or c')), 'not (a and b) or c');
});
it('pasted text means the same: CRLF, tabs, a byte order mark, no final newline (#176)', () => {
  const plain = 'preset "é"\n# café\nub = 512\n';
  const pasted = '﻿preset "é"\r\n# café\r\n\tub\t=\t512';
  assert.strictEqual(format(parse(pasted).program), format(parse(plain).program));
  assert.deepStrictEqual(Arr.map(parse('preset "é" x').diagnostics, (d) => d.column), [12]);
});
it('a source beyond the limits is one diagnostic, not a stack overflow (#176)', () => {
  assert.strictEqual(parse('x'.repeat(LIMITS.sourceChars + 1)).diagnostics.length, 1);
  const deep = `ub = ${'('.repeat(1000)}1${')'.repeat(1000)}`;
  assert.match(parse(deep).diagnostics[0]?.message ?? '', /nested too deeply/);
  assert.match(parse('ub = 1e400').diagnostics[0]?.message ?? '', /not a finite number/);
});
it('format then parse is the identity on every reference program', () => { /* each testdata/syntax/*.preset */ });
```

Reference programs: `example.preset`, `every-statement.preset`, `operators.preset` (every operator, precedence and
associativity), `comments.preset`, `errors.preset` (one broken line of each kind, with `errors.diagnostics.json`:
`[line, column, message]` in order).

- [ ] **Step 3: Run them** — `pnpm exec vitest run packages/webui-presets` → FAIL (`parse` is not exported).

- [ ] **Step 4: Implement the lexer, the parser and the formatter**. A hand-written lexer over the line, a recursive
      descent parser with a depth counter (a level beyond `LIMITS.depth` stops the line with `nested too deeply`).
      `format` writes one statement per line, single spaces around binary operators, parentheses only where
      precedence or associativity needs them, a number as `String(n)`, and ends with a newline; comments are not
      kept.

- [ ] **Step 5: Run** `pnpm exec vitest run packages/webui-presets packages/webui-shared`, `pnpm lint`, `pnpm check`
      → PASS, no `effect(` line.

- [ ] **Step 6: Commit** — `feat: The syntax of the preset language in a new package (#176)`

### Task 3: The context and the checker

**Files:**

- Create: `packages/webui-presets/src/{types.ts,context.ts,targets.ts,signatures.ts,checker.ts}` and their tests,
  `src/testdata/check/*.preset` with `*.expected.json`

**Interfaces:**

- Consumes: `parse`, `Program`, `Expr`, `Span`, `LIMITS` (Task 2); `BENCH_FIELDS`, `FIELD_ORDER`, `CACHE_TYPES`,
  `SPLIT_MODES`, `FLASH_ATTN`, `Diagnostic` (shared).
- Produces:

```ts
export type Type =
  | { readonly _tag: 'Number' } | { readonly _tag: 'Boolean' } | { readonly _tag: 'String' }
  | { readonly _tag: 'Symbols'; readonly names: ReadonlyArray<string> }
  | { readonly _tag: 'List'; readonly of: Type } | { readonly _tag: 'Empty' }
  | { readonly _tag: 'Record'; readonly fields: Readonly<Record<string, Type>> };
/** `devices gpus cpu ram model estimate` as one Schema. */
export const PresetContext: Schema.Codec<…>;
export type PresetContext = typeof PresetContext.Type;
export type EstimateView = PresetContext['estimate'];
export type Stage1Context = Omit<PresetContext, 'estimate'>;
export const typeOfSchema: (ast: SchemaAST.AST) => Type;
export interface Compiled {
  readonly source: string;
  readonly program: Program;
  /** Every diagnostic of the lexer, the parser and the checker, in source order. */
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  /** No diagnostic. */
  readonly ok: boolean;
  readonly name: string;
  readonly description: string;
}
export const compile: (source: string) => Compiled;
```

`typeOfSchema` maps `String`, `Number`, `Boolean`, a `Union` of string `Literal`s (symbols), `Arrays` with one rest
element (list) and `Objects` (record), and throws on any other node. `signatures.ts` holds each builtin's parameter
and result types and its stage; `targets.ts` the type each objective and each `BenchParams` field expects.

- [ ] **Step 1: Write the failing tests**

```ts
it('the context gives the checker its types', () => {
  const t = typeOfSchema(PresetContext.ast);
  assert.deepStrictEqual(fieldOf(t, 'gpus', 'role'), { _tag: 'Symbols', names: ['gpu', 'duplicate', 'integrated', 'host'] });
  assert.deepStrictEqual(fieldOf(t, 'estimate', 'dev'), { _tag: 'List', of: { _tag: 'String' } });
});
it('every field of BenchParams has a target type, and each symbol it lists decodes with the field', () => { /* FIELD_ORDER × targets */ });
it('the example checks', () => {
  const c = compile(EXAMPLE);
  assert.deepStrictEqual(c.diagnostics, []);
  assert.deepStrictEqual([c.name, c.description], ['Coding agent', 'Long prompts on a machine with several cards']);
});
it.each([
  ['ctxTarget = estimate.ctx', 'ctxTarget is set before the estimate: it cannot read estimate'],
  ['ub = tg', 'ub is set before the run: it cannot read tg'],
  ['sweep ub = [tg]', 'sweep is set before the run: it cannot read tg'],
  ['score = tg + estimate.ncmoe', 'the score reads the run only (pp, tg, ctx): it cannot read estimate'],
  ['let n = count(gpus)\nscore = tg * n', 'the score reads the run only (pp, tg, ctx): n reads gpus'],
  ['kvPreferred = q4_0', 'expected f16 or q8_0'],
  ['placement = gpuz', 'unknown name or value “gpuz”'],
  ['ub = if 1 then 2 else 3', 'expected a boolean'],
  ['ub = ram.free', 'ram has no field free'],
  ['ub = count(1)', 'count: expected a list'],
  ['ub = around(1, 2)', 'around takes 3 values'],
  ['sweep ncmoe = 4', 'sweep takes a list'],
  ['sweep nope = [1]', 'unknown field “nope”'],
  ['let gpus = 1', 'gpus is already defined'],
  ['ub = 512\nub = 1024', 'ub is already set on line 2'],
])('%s is refused: %s', (lines, message) => { /* compile(`preset "x"\n${lines}`) has exactly this diagnostic */ });
it('a program without a preset statement is refused on line 1', () => { /* 'a preset needs a name: preset "…"' */ });
```

Reference programs under `testdata/check/`: each `<name>.preset` with `<name>.expected.json`
(`{ diagnostics: [[line, column, message]] }`), one per rule of "The language": names, `if` joins, lists, every
statement target, every stage rule, every duplicate, every builtin's arity and types.

- [ ] **Step 2: Run them** → FAIL.

- [ ] **Step 3: Implement** `types.ts` (`Type`, `join`, `accepts`, `show`), `context.ts`, `targets.ts`,
      `signatures.ts` and `checker.ts`. The checker annotates each expression with its type and its stage (a
      `Map<Expr, …>` kept inside `Compiled`, not part of its interface) for the evaluator.

- [ ] **Step 4: Run** the package's tests, `pnpm lint`, `pnpm check` → PASS.

- [ ] **Step 5: Commit** — `feat: Types, stages and the context of the preset language (#176)`

### Task 4: The evaluator and the builtins

**Files:**

- Create: `packages/webui-presets/src/{values.ts,eval.ts,builtins.ts}` and their tests,
  `packages/webui-presets/src/testing/context.ts`
- Modify: `packages/webui-shared/src/tuning.ts` (`around`, `deviceSets`, used by `suggestedSpace`) and its test

**Interfaces:**

- Consumes: `Compiled` and its annotations, `PresetContext`, `signatures.ts` (Task 3).
- Produces, in `@llama-webui/shared`:

```ts
/** `n - span`… `n + span` by `step`: negatives dropped, duplicates removed. */
export const around: (o: { readonly n: number; readonly step: number; readonly span: number }) => Array<number>;
/** The card sets worth comparing: `current`, every dedicated card, the CUDA ones, the largest alone; none when fewer than two differ. */
export const deviceSets: (o: { readonly current: ReadonlyArray<string>; readonly gpus: ReadonlyArray<Pick<BenchDevice, 'id' | 'backend' | 'totalMib'>> }) => Array<Array<string>>;
```

- Produces, in the package:

```ts
export type Value = number | boolean | string | Sym | ReadonlyArray<Value> | { readonly [field: string]: Value };
export interface Sym { readonly _tag: 'Symbol'; readonly name: string }
export interface RunView { readonly pp: number; readonly tg: number; readonly ctx: number }
export interface Scope { readonly context: Partial<PresetContext>; readonly run?: RunView; readonly lets: ReadonlyMap<string, Value> }
/** Evaluates a checked expression; a failure is one diagnostic at the expression that failed. */
export const evaluate: (o: { readonly expr: Expr; readonly scope: Scope }) => Result.Result<Value, Diagnostic>;
// testing/context.ts: CONTEXT (the cards of hw3 and a MoE model, as plain literals), NO_GPU (no device), HOST_ONLY (BLAS)
```

- [ ] **Step 1: Write the failing tests** (`eval.test.ts`, with a helper `value(source, context?)` that compiles
      `preset "x"\nlet v = <source>` and evaluates `v`; `tuning.test.ts` in shared)

```ts
it('around keeps the neighbours that are not negative', () => {
  assert.deepStrictEqual(around({ n: 4, step: 4, span: 8 }), [0, 4, 8, 12]);
  assert.deepStrictEqual(around({ n: 16, step: 4, span: 8 }), [8, 12, 16, 20, 24]);
});
it('deviceSets lists the current set first and nothing when only one set exists', () => {
  assert.deepStrictEqual(deviceSets({ current: ['CUDA0'], gpus: gpuDevices(hw3().devices) }),
    [['CUDA0'], ['CUDA0', 'CUDA1', 'Vulkan3'], ['CUDA0', 'CUDA1'], ['Vulkan3']]);
  assert.deepStrictEqual(deviceSets({ current: ['none'], gpus: [] }), []);
});
it.each([
  ['1 + 2 * 3', 7], ['(1 + 2) * 3', 9], ['7 % 4', 3], ['-2 - -3', 1], ['0.6 * 1000 + 0.4 * 50', 0.6 * 1000 + 0.4 * 50],
  ['if 1 < 2 and not (2 < 1) then 1 else 2', 1], ['count([1, 2, 3])', 3], ['contains(["a", "b"], "b")', true],
  ['min(2, 3) + max(2, 3)', 5], ['clamp(9, 1, 4)', 4], ['gib(1) / mib(1)', 1024], ['round(2.5)', 3], ['floor(-0.5)', -1],
])('%s gives %s', (source, expected) => { /* … */ });
it('reads the context', () => {
  /* on CONTEXT: count(gpus) → 3, count(devices) → 7, cpu.physicalCores → 6, contains(cpu.flags, "avx512f") → true,
     ram.availableBytes > gib(48) → true, model.moe → true, deviceSets(["CUDA0"]) → the four sets above */
});
it.each([
  ['1 / 0', 'division by zero'], ['5 % 0', 'division by zero'], ['1e308 * 10', 'the result is not a finite number'],
  ['around(0, 0.001, 1000000000)', 'around gives more than 1024 values'], ['around(4, 0, 8)', 'the step of around must be above 0'],
])('%s is a diagnostic: %s (#176)', (source, message) => { /* Result.isFailure, message, the span of the operator or call */ });
```

- [ ] **Step 2: Run them** → FAIL.

- [ ] **Step 3: Implement**. Rewrite `suggestedSpace` on `around` and `deviceSets`, same results (the parity test
      stays green). `evaluate` walks the checked tree and returns `Result.fail` at the first failure; `around` counts
      its values before building them.

- [ ] **Step 4: Run** `pnpm exec vitest run packages app/server/tuning app/src/lib`, `pnpm lint`, `pnpm check` → PASS.

- [ ] **Step 5: Commit** — `feat: Evaluation of the preset language (#176)`

### Task 5: Resolution, the shipped presets, the frozen snapshots

**Files:**

- Create: `packages/webui-presets/src/{resolve.ts,score.ts,builtinPresets.ts,legacy.ts}` and their tests,
  `src/testing/generate.ts`, `src/properties.test.ts`, `src/testdata/resolve/*.preset` with `*.expected.json`

**Interfaces:**

- Consumes: `compile`, `evaluate`, `PresetContext`, `Stage1Context`, `EstimateView`; `Objective`, `PresetSnapshot`,
  `SweepSpace`, `BENCH_FIELDS`, `PRESET_IDS`, `PresetId`, `Estimate` (shared).
- Produces:

```ts
type Failure = ReadonlyArray<Diagnostic>;
/** Stage 1: what the preset asks of the estimator. A preset that is not `ok` fails with its own diagnostics. */
export const resolveObjective: (o: { readonly preset: Compiled; readonly context: Stage1Context }) => Result.Result<Objective, Failure>;
/** Stage 2: the search space around the estimate. */
export const resolveSpace: (o: { readonly preset: Compiled; readonly context: PresetContext }) => Result.Result<SweepSpace, Failure>;
/** What a sweep keeps: the name, the minimum context and the score with its `let`s inlined. */
export const snapshot: (o: { readonly id: string; readonly preset: Compiled; readonly context: Stage1Context }) => Result.Result<PresetSnapshot, Failure>;
export type ScoreFn = (run: RunView) => number | null;
/** The score of a snapshot. A source that does not compile, or that reads anything but `pp`, `tg` and `ctx`, scores null. */
export const scoreFn: (source: string) => ScoreFn;
export interface BuiltinPreset { readonly id: PresetId; readonly name: string; readonly description: string; readonly source: string; readonly compiled: Compiled }
/** The five shipped presets, in the order of `PRESET_IDS`, compiled on first use. */
export const builtinPresets: () => ReadonlyArray<BuiltinPreset>;
export const builtinPreset: (id: PresetId) => BuiltinPreset;
/** What a sweep stored before snapshots ranks by: frozen, never edited. */
export const LEGACY_SNAPSHOTS: Readonly<Record<PresetId, PresetSnapshot>>;
/** The `estimate` root of the context, from an estimate. */
export const estimateView: (e: Omit<Estimate, 'space'>) => EstimateView;
```

- The shipped sources (`builtinPresets.ts`). `chat` in full; the others differ by the table and keep the two `sweep`
  lines of `chat`:

```
preset "Responsive chat"
description "generation throughput first, 32k context"
ctxTarget = 32768
ctxMin = 8192
kvPreferred = f16
ub = 512
sweep ncmoe = if estimate.ncmoe > 0 then around(estimate.ncmoe, 4, 8) else []
sweep dev = deviceSets(estimate.dev)
score = tg
```

| id        | name               | description                                          | ctxTarget   | ctxMin | kv     | ub   | more                                      | score                 |
| --------- | ------------------ | ---------------------------------------------------- | ----------- | ------ | ------ | ---- | ----------------------------------------- | --------------------- |
| `chat`    | Responsive chat    | generation throughput first, 32k context             | 32768       | 8192   | `f16`  | 512  |                                           | `tg`                  |
| `agent`   | Agent & RAG        | long prompts: prompt processing and generation       | 65536       | 16384  | `q8_0` | 2048 | `sweep ub = [512, 2048]`                  | `0.6 * pp + 0.4 * tg` |
| `context` | Max context        | the largest context that fits, then generation       | `unlimited` | 8192   | `q8_0` | 512  |                                           | `ctx * 1000000 + tg`  |
| `fit`     | Make the model fit | get it to start and reply, even slowly               | 8192        | 8192   | `q8_0` | 512  |                                           | `tg`                  |
| `big`     | 100 GB model       | MoE experts in RAM, attention and norms on all cards | 32768       | 8192   | `q8_0` | 512  | `placement = wide`, `ramOverflow = allow` | `tg`                  |

`LEGACY_SNAPSHOTS[id]` is `{ id, name, ctxMin, score }` of that row, written out as literals.

- [ ] **Step 1: Write the failing tests**

```ts
it('the five shipped presets compile without a diagnostic, in the order of PRESET_IDS', () => {
  for (const p of builtinPresets()) assert.deepStrictEqual(p.compiled.diagnostics, []);
  assert.deepStrictEqual(Arr.map(builtinPresets(), (p) => p.id), [...PRESET_IDS]);
});
it('each shipped preset resolves to the objective it had in TypeScript', () => {
  assert.deepStrictEqual(objectiveOf('chat'),
    { ctxTarget: 32768, ctxMin: 8192, kvPreferred: 'f16', ub: 512, placement: 'auto', ramOverflow: 'refuse' });
  assert.deepStrictEqual(objectiveOf('agent'),
    { ctxTarget: 65536, ctxMin: 16384, kvPreferred: 'q8_0', ub: 2048, placement: 'auto', ramOverflow: 'refuse' });
  assert.strictEqual(objectiveOf('context').ctxTarget, 'unlimited');
  assert.deepStrictEqual(objectiveOf('big'),
    { ctxTarget: 32768, ctxMin: 8192, kvPreferred: 'q8_0', ub: 512, placement: 'wide', ramOverflow: 'allow' });
});
it('the search space follows the estimate', () => {
  assert.deepStrictEqual(spaceOf('agent', { ncmoe: 12, dev: ['CUDA0'] }),
    { ncmoe: [4, 8, 12, 16, 20], dev: [['CUDA0'], ['CUDA0', 'CUDA1', 'Vulkan3'], ['CUDA0', 'CUDA1'], ['Vulkan3']], ub: [512, 2048] });
});
it('on a machine without a card, the shipped presets resolve and sweep no device (#176)', () => {
  /* NO_GPU and HOST_ONLY: every resolveObjective and snapshot succeeds; spaceOf('chat', { ncmoe: 0, dev: ['none'] }) is {} */
});
it('a snapshot keeps the score with its lets inlined', () => {
  const p = compile('preset "x"\nctxMin = 4096\nlet fast = tg * 2\nlet w = 0.7\nscore = w * pp + (1 - w) * fast');
  assert.deepStrictEqual(Result.getOrThrow(snapshot({ id: 'x', preset: p, context: CONTEXT })),
    { id: 'x', name: 'x', ctxMin: 4096, score: '0.7 * pp + (1 - 0.7) * (tg * 2)' });
});
it('the frozen snapshots are the snapshots of the shipped presets today', () => {
  for (const id of PRESET_IDS) assert.deepStrictEqual(snapshotOf(id), LEGACY_SNAPSHOTS[id]);
  assert.strictEqual(scoreFn('0.6 * pp + 0.4 * tg')({ pp: 1005, tg: 49.5, ctx: 8192 }), 0.6 * 1005 + 0.4 * 49.5);
  assert.strictEqual(scoreFn('ctx * 1000000 + tg')({ pp: 1, tg: 49.5, ctx: 131072 }), 131072 * 1e6 + 49.5);
});
it('a score that fails scores null instead of throwing (#176)', () => {
  assert.isNull(scoreFn('tg / (pp - pp)')({ pp: 1, tg: 1, ctx: 1 }));
  assert.isNull(scoreFn('tg +')({ pp: 1, tg: 1, ctx: 1 }));
  assert.isNull(scoreFn('count(gpus)')({ pp: 1, tg: 1, ctx: 1 }));
  assert.isNull(scoreFn('"fast"')({ pp: 1, tg: 1, ctx: 1 }));
});
it.each([
  ['ctxTarget = 32768.5', 'ctxTarget: expected a whole number'], ['ctxMin = 0', 'ctxMin: at least 256'],
  ['ctxMin = 65536', 'ctxMin is above ctxTarget (32768)'], ['sweep ncmoe = [-1]', 'ncmoe: at least 0'],
  ['ub = count(gpus) / (count(gpus) - 3)', 'division by zero'],
])('%s fails the resolution on its line: %s (#176)', (line, message) => { /* on CONTEXT (three cards) */ });
it('every failure of a stage is reported, not only the first', () => { /* ctxMin = 0 and ub = 0: resolveObjective fails with both */ });
```

The test "the frozen snapshots are…" holds while the shipped presets are the ones of this plan: a later change of a
shipped preset replaces it with a test of that preset, and leaves `legacy.ts` alone.

`properties.test.ts`, over 500 seeds each, from `testing/generate.ts` (a `mulberry32` generator; `randomText(seed)`
mixes the language's tokens, random characters and line ends; `randomSyntax(seed)` builds a program from the grammar,
of any types):

```ts
it('any text compiles and resolves without throwing', () => { /* compile, the three resolutions on CONTEXT, scoreFn */ });
it('format then parse is the identity on generated programs', () => { /* format(parse(format(p)).program) === format(p) */ });
```

Reference programs under `testdata/resolve/` with `{ objective, space, score }` or `{ diagnostics }` on `CONTEXT`:
the example, each shipped preset, a preset using every builtin, one per failure above.

- [ ] **Step 2: Run them** → FAIL.

- [ ] **Step 3: Implement**. `resolveObjective` evaluates the `let`s of stage ≤ 1 once, then the objective, validates
      it (targets of "The language") and gathers every diagnostic rather than stopping at the first. `resolveSpace`
      adds the `let`s of stage 2 and decodes each value with `BENCH_FIELDS[field]`. `snapshot` inlines the `let`s of
      the score and prints it with `formatExpr`. `scoreFn` parses with `parseExpr`, checks against the run alone, and
      evaluates.

- [ ] **Step 4: Run** `pnpm exec vitest run packages/webui-presets`, `pnpm lint`, `pnpm check` → PASS.

- [ ] **Step 5: Commit** — `feat: The five shipped presets written in the preset language (#176)`

### Task 6: The estimator takes an objective

**Files:**

- Create: `app/server/tuning/presetContext.ts`, `app/server/tuning/recommend.ts` and their tests
- Modify: `app/server/tuning/estimate.ts`, `estimate.test.ts` (its `run` helper), `http.ts`, `parity.test.ts` (the
  `recommendation` helper only), `packages/webui-shared/src/tuning.ts` (`Estimate.space`),
  `app/server/contract/golden.json` (regenerated)

**Interfaces:**

- Consumes: `builtinPreset`, `resolveObjective`, `resolveSpace`, `estimateView`, `Stage1Context` (Task 5);
  `budgetBytes` (`app/server/tuning/memory.ts`), `deviceRole`, `gpuDevices` (shared).
- Produces:

```ts
// estimate.ts
export interface EstimateInput { /* as today */ readonly preset: PresetId; /** What the preset asks for. */ readonly objective: Objective }
export const estimate: (input: EstimateInput) => Omit<Estimate, 'space'>;
// presetContext.ts
/** What a preset reads before the estimate. */
export const presetContext: (o: { readonly hw: TuningHardware; readonly model: ModelInfo }) => Stage1Context;
// recommend.ts
export type RecommendInput = Omit<EstimateInput, 'objective'>;
/** The shipped preset resolved on this machine and model, the estimate under its objective, its search space. */
export const recommend: (input: RecommendInput) => Estimate;
```

`Estimate` gains `space: SweepSpace` (described as "The preset's search space around the recommendation").

- [ ] **Step 1: Write the failing tests** (`presetContext.test.ts`, `recommend.test.ts`)

```ts
it('a device carries its role and its budget, and gpus keeps the dedicated cards', () => {
  const c = presetContext({ hw: hw3(), model: fakeModel() });
  assert.deepStrictEqual(Arr.map(c.devices, (d) => d.role), ['gpu', 'gpu', 'integrated', 'duplicate', 'duplicate', 'gpu', 'host']);
  assert.deepStrictEqual(Arr.map(c.gpus, (d) => d.id), ['CUDA0', 'CUDA1', 'Vulkan3']);
  assert.strictEqual(c.devices[0]?.budgetMib, budgetBytes(hw3().devices[0]!) / MiB);
  assert.strictEqual(c.devices[0]?.otherUsedMib, 0);
});
it('the model is a MoE when it has expert tensors, and the context decodes with its schema', () => {
  const c = presetContext({ hw: hw3(), model: fakeModel({ experts: 128 }) });
  assert.isTrue(c.model.moe);
  assert.isFalse(presetContext({ hw: hw3(), model: fakeModel() }).model.moe);
  /* the stage 1 fields of PresetContext decode c */
});
it('recommend gives the estimate and the space of the preset', () => {
  const e = recommend({ model: fakeModel({ experts: 128, expertBytesPerLayer: 2.1 * GiB }), hw: hw3(), preset: 'agent', mmprojBytes: 0, draftBytes: 0 });
  assert.deepStrictEqual(e.space.ub, [512, 2048]);
  assert.strictEqual(e.preset, 'agent');
});
```

In `parity.test.ts`, the helper becomes:

```ts
const recommendation = (input: Omit<EstimateInput, 'preset' | 'objective'>, preset: PresetId) => {
  const { space, ...estimate } = recommend({ ...input, preset });
  return { estimate, space };
};
```

- [ ] **Step 2: Run them** → FAIL (`recommend` does not exist).

- [ ] **Step 3: Implement**. In `estimate.ts`, `presetOf(input.preset)` gives way to `input.objective`:
      `ctxTarget` `unlimited` reads as `Number.POSITIVE_INFINITY`; `input.preset === 'big'` becomes
      `objective.ramOverflow === 'allow'` for `allowOverflow` and `objective.placement === 'wide'` for the families
      and for the text of the `-ncmoe` row; the reply's `preset` stays `input.preset`. `recommend` resolves the
      objective, estimates, resolves the space on `estimateView(estimate)`; a shipped preset that fails to resolve
      is a defect (`Result.getOrThrowWith`, message `the shipped preset <id> does not resolve: <first diagnostic>`).
      The `estimate` handler calls `recommend`. `estimate.test.ts` keeps its tests: its `run` helper calls
      `recommend`.

- [ ] **Step 4: Run and check the parity**

Run: `pnpm exec vitest run app/server/tuning packages`, then `git status --short app/server/tuning/parity.golden.json`
Expected: PASS, and no line for the golden (untouched).

- [ ] **Step 5: Regenerate the contract golden** —
      `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts`; its diff holds only the new `space`
      of the estimate replies and the schema's new field. `pnpm lint`, `pnpm check` → PASS.

- [ ] **Step 6: Commit** — `refactor: The estimator plans on a preset's objective (#176)`

### Task 7: A sweep keeps a snapshot and ranks by it

**Files:**

- Modify: `packages/webui-shared/src/sweep.ts` and `sweep.test.ts`, `app/server/bench/SweepsRepo.ts` and its test,
  `app/server/bench/http.ts`, `BenchRunner.ts` (`sweepRunSpec` takes a spec without its `preset`: it is called with
  the request and with the stored spec), `app/server/tuning/space.ts` and `space.test.ts`, `http.ts` (the `plan`
  handler), `parity.test.ts` (the `ranking` helper only), `app/server/contract/golden.json`

**Interfaces:**

- Consumes: `snapshot`, `scoreFn`, `LEGACY_SNAPSHOTS`, `builtinPreset`, `resolveObjective`, `presetContext`.
- Produces, in `@llama-webui/shared`:

```ts
// StoredSweepSpec.preset: PresetSnapshot (SweepSpec.preset stays the id a person picks)
export function sweepCtx(spec: { readonly serverArgs: ReadonlyArray<string>; readonly preset: Pick<PresetSnapshot, 'ctxMin'> }): number;
export interface ScoreOptions { readonly score: (run: { readonly pp: number; readonly tg: number; readonly ctx: number }) => number | null; readonly ctx: number }
// scoreOf and rankRuns keep their dual signatures over ScoreOptions
```

`SweepsRepo.create(spec: SweepSpec, preset: PresetSnapshot)`; `PlanInput` gains `ctxMin: number`.

- [ ] **Step 1: Write the failing tests**

```ts
// sweep.test.ts
it('ranks by the score it is given', () => { /* today's assertions, with { score: (r) => r.tg, ctx } and { score: (r) => 0.6 * r.pp + 0.4 * r.tg, ctx } */ });
it('a run whose score is null is left unranked, after the ranked ones (#176)', () => {
  const ranked = rankRuns(RUNS, { score: (r) => (r.tg > 40 ? r.tg : null), ctx: 8192 });
  assert.deepStrictEqual(Arr.map(ranked, (r) => r.rank), [1, 2, 3, null, null]);
});
it('a score that grows when a run slows down gives no negative noise band (#176)', () => {
  const ranked = rankRuns(RUNS, { score: (r) => -r.tg, ctx: 8192 });
  assert.isFalse(Arr.some(ranked, (r) => r.tie));
});
// SweepsRepo.test.ts
it('a sweep stored with the old preset id reads as its frozen snapshot (#176)', () => {
  /* INSERT a row whose spec_json holds "preset":"agent"; get(id).spec.preset deep-equals LEGACY_SNAPSHOTS.agent */
});
it('a new sweep stores the snapshot it was created with', () => { /* create(spec, snap); the row's spec_json holds the object; get returns it */ });
// space.test.ts
it('a sweep without -c is planned at the preset minimum context', () => { /* planSweep({ …, ctxMin: 16384 }) fits at 16384 */ });
// BenchRunner.test.ts
it('a sweep whose stored score does not compile has no best run and still validates nothing (#176)', () => {
  /* a sweep row whose snapshot score is 'tg +': its runs finish, best_run_id stays null, validate answers NothingToValidate */
});
```

In `parity.test.ts`, the helper becomes:

```ts
const ranking = (runs: ReadonlyArray<BenchRun>, preset: PresetId, ctx: number) =>
  Arr.map(rankRuns(runs, { score: scoreFn(LEGACY_SNAPSHOTS[preset].score), ctx }), (r) => ({ id: r.run.id, score: r.score, rank: r.rank, tie: r.tie }));
```

- [ ] **Step 2: Run them** → FAIL.

- [ ] **Step 3: Implement**. `scoreOf` calls `options.score({ pp: run.pp.tps, tg: run.tg.tps, ctx })`; the band is
      `Math.max(0, score - (degraded ?? score))` where `degraded` is the score at `pp * (1 - NOISE.pp)` and
      `tg * (1 - NOISE.tg)`. `SweepsRepo` decodes `spec_json` with a row schema whose `preset` is the union of
      `PresetSnapshot` and the old literal, and maps a literal to `LEGACY_SNAPSHOTS`. The `create` handler of the
      sweeps and the `plan` handler resolve the shipped preset on `presetContext(…)` for `ctxMin` and, for `create`,
      the snapshot (`id`: the preset's id). `BenchRunner` ranks with
      `{ score: scoreFn(sweep.spec.preset.score), ctx: sweepCtx(sweep.spec) }`.

- [ ] **Step 4: Run** `pnpm exec vitest run app/server packages` (the golden of the parity untouched), regenerate the
      contract golden (its diff: `preset` of a sweep's `spec` becomes `{ id, name, ctxMin, score }`), `pnpm lint`,
      `pnpm check` → PASS.

- [ ] **Step 5: Commit** — `refactor: A sweep stores its preset's snapshot and ranks by its score (#176)`

### Task 8: The web reads the presets from the package

**Files:**

- Modify: `app/src/features/tuning/{PresetPicker,SweepCard,SweepHistory,RankingTable}.tsx`, `actions.ts`,
  `app/src/lib/tuning.ts` and its tests, `packages/webui-shared/src/tuning.ts` (`Preset`, `PRESETS`, `presetOf` and
  `suggestedSpace` removed; `PRESET_IDS`, `PresetId`, `NOISE` stay), `packages/webui-shared/src/tuning.test.ts`

**Interfaces:**

- Consumes: `builtinPresets`, `builtinPreset`, `scoreFn` (package); `Estimate.space`, `PresetSnapshot` (shared).

- [ ] **Step 1: Write the failing test** (`app/src/lib/tuning.test.ts`)

```ts
it('“Start from the recommendation” takes the search space of the estimate', () => {
  useTuning.setState({ estimate: { ...ESTIMATE, space: { ub: [512, 2048] } }, hardware: HW });
  useTuning.getState().suggestSpace();
  assert.deepStrictEqual(useTuning.getState().space, { ub: [512, 2048] });
  assert.deepStrictEqual(useTuning.getState().base, ESTIMATE.params);
});
```

- [ ] **Step 2: Run it** → FAIL.

- [ ] **Step 3: Implement**. The picker lists `builtinPresets()` (`name`, `description`), same markup; the sweep's
      default name and the profile's name use `builtinPreset(id).name`; `SweepCard` and `SweepHistory` show
      `sweep.spec.preset.name`; `RankingTable` ranks with `scoreFn(sweep.spec.preset.score)`, memoized on the source.
      Then delete what is no longer used in the shared package. `site/src/landing/` keeps its own copy of the five
      names: nothing changes there.

- [ ] **Step 4: Run** `pnpm exec vitest run app/src packages`, `pnpm lint`, `pnpm check`,
      `grep -rn "presetOf\|suggestedSpace" app packages --include='*.ts' --include='*.tsx' | grep -v node_modules`
      (no line) → PASS.

- [ ] **Step 5: Commit** — `refactor: The Tuning page reads presets, search space and score from the language (#176)`

### Task 9: Documentation, the whole suite, a running instance

**Files:**

- Create: `site/content/developers/presets.mdx` (the package: its modules, the language as it is, the stages, the
  context, the limits, how the server and the web use it), its entry in `site/content/nav.ts`
- Modify: `site/content/developers/shared.mdx` (`presets.ts`, what left `tuning.ts`),
  `developers/server/tuning.mdx` (objective, `recommend`, `presetContext`), `developers/server/bench.mdx` (the
  snapshot, the ranking), `developers/server/database.mdx` (`spec_json` holds a snapshot; an earlier version does not
  read a sweep created from this one), `developers/architecture.mdx` if it lists the packages,
  `developers/contributing/workflow.mdx` (a row: `packages/webui-presets/**` → the package's page), `CLAUDE.md`

- [ ] **Step 1: Write the pages.** No user page changes: nothing changes on screen.

- [ ] **Step 2: Run everything** — `pnpm lint`, `pnpm check` (`pnpm check 2>&1 | grep -c 'effect('` → 0), `pnpm test`,
      `pnpm site:build`, `pnpm --dir site check-links`. Expected: all green. Then
      `git log --oneline master.. -- app/server/tuning/parity.golden.json` → one commit, Task 1's.

- [ ] **Step 3: Check on a throwaway instance** (a copy of a data directory that holds sweeps, a free port that is not
      7860, 7861 or 8080, `LLAMA_WEBUI_HOST=0.0.0.0`, no model on the GPUs): the Tuning page shows the same five
      presets, the same estimate and "Start from the recommendation" space as `master` for one model under `chat`,
      `agent` and `big`; an old sweep opens with its preset's name and the same ranking as on `master`; `sqlite3`
      shows its `spec_json` still holds `"preset":"…"` as a string, and a sweep created now holds the object.

- [ ] **Step 4: Commit** — `docs: The preset language package and what a sweep stores (#176)`

## Out of this lot (L3b)

**The rest of the language**: the statements `pin`, `flag` and `env`; `where`, `map` and `sort by` over lists; unknown
values (`T?`, `??`, `known`) and with them `pcieGen`, `pcieWidth` and `p2p` on a device and the model's optional
fields; the builtins `sum`, `first`, `any`, `all`, `range`, `kvBytes` and `computeBytes` (with the memory helpers moved
to the shared package); the `software` root with `has` and `versionAtLeast`; a score that reads the machine, if it is
wanted; what a preset reads and emits; an evaluation budget, once a program can loop over a list; a diagnostic's
severity.

**Custom presets**: the `tuning_presets` table and migration `0019`, `PresetsApi` (`context` and `evaluate` included),
`ResolvedPreset`, the picker's badges, Edit and Duplicate, `PresetEditor`, a preset's pins, flags and variables
applied to the estimate, the sweep and the created profile, the allow-list and file import and export, the user guide
of the language, the Tuning screenshots.
