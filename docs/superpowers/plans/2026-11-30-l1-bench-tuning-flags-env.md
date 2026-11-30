# L1: flags and environment variables on Benchmark and Tuning (#175) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A run and a sweep carry their own environment variables and free llama-bench flags, and the Tuning page's
llama-server flags become editable.

**Architecture:** Two new fields on the shared spec base (`env`, `benchArgs`), so `BenchSpec` and `SweepSpec` get them
together and stored rows default them. The server merges the run's variables over the source profile's and appends
the free flags to the llama-bench command. The web reuses the profile editors, moved to `app/src/components/args/`.

**Tech Stack:** Effect `Schema` (shared), Effect services (server), React 19 + zustand (web), Vitest and
`@effect/vitest`.

**Spec:** `docs/superpowers/specs/2026-11-30-tuning-presets-design.md` (section "L1").

## Global Constraints

- Read `app/node_modules/effect/CLAUDE.md` completely before writing Effect code, and
  `docs/superpowers/poc-effect/conventions.md` before touching `app/server/`.
- UI text, server messages, comments, test names and commits are in English.
- A test written for this issue ends its name with `(#175)`.
- Environment precedence: `settings.env < source profile env < run env`.
- A flag covered by a structured field stays refused (`<flag>: use the <short> field`).
- No `fetch`, `node:*`, timers or `JSON` in `app/server/` (the Effect language service refuses them).
- A test port is never 7860, 7861 or 8080.
- Green before the pull request: `pnpm lint`, `pnpm check` (no `effect(` line), `pnpm test`.
- No screenshot retake for this lot (two more fields on existing forms).

## Review Focus

1. A run or a sweep stored before this change (no `env`, no `benchArgs` in its `spec_json`) still lists, restarts and
   resumes: both default. Test in Task 1.
2. A llama-bench flag given a list (`--poll 0,50`) makes llama-bench run several tests where the app reads one result:
   refused where it stands. Test in Task 1.
3. The same variable set in Settings, in the source profile and on the run: the run's value reaches both tools. Tests
   in Task 2.
4. A variable typed without `=` or with a name that is not a shell name: an error on the field, no request. A profile
   created through the API with such a name is refused by the server. Tests in Tasks 1 and 4.
5. A server flag typed on the Tuning page that the recommendation also sets (`-c`, `--numa`): the created profile keeps
   the recommendation's, and the card names the typed flags it replaced. Test in Task 5.

---

### Task 1: Shared schemas (`env`, `benchArgs`, variable names)

**Files:**

- Modify: `packages/webui-shared/src/settings.ts:17-24`, `profile.ts:65-67`, `bench.ts:148-215`, `sweep.ts:71-102`,
  `index.ts`
- Test: `packages/webui-shared/src/bench.test.ts`, `sweep.test.ts`, `profile.test.ts`
- Docs: `site/content/developers/shared.mdx` (the `bench.ts` helpers and `serverArgsField` rows)

**Interfaces:**

- Produces:
  - `EnvVars` (`settings.ts`, exported): today's private `Env` schema, renamed.
  - `BENCH_MANAGED_FLAGS: ReadonlyArray<string>` =
    `-m --model -hf -hfr --hf-repo -hff --hf-file -hft --hf-token -o --output -oe --output-err -r --repetitions -p --n-prompt -n --n-gen -pg --progress --list-devices -h --help --version`.
  - `serverArgIssue(arg: string): Option.Option<string>` (exported as is) and
    `benchArgIssue(arg: string): Option.Option<string>`.
  - `benchArgsField` (a `Schema.Array(Schema.String)` with a default of `[]`, like `serverArgsField`).
  - `benchSpecBase.env` (`EnvVars`, default `{}`) and `benchSpecBase.benchArgs` (`benchArgsField`);
    `storedSpecBase.env` (`Schema.Record(Schema.String, Schema.String)`, decoding default `{}`) and
    `storedSpecBase.benchArgs` (`Schema.Array(Schema.String)`, decoding default `[]`).
  - `BenchSpec`, `SweepSpec` and their stored forms therefore have `env: Record<string, string>` and
    `benchArgs: ReadonlyArray<string>`.

- [ ] **Step 1: Write the failing tests**

```ts
// bench.test.ts
const base = { kind: 'bench', modelPath: '/m/a.gguf' };

/** The issues of a spec the schema refuses (the idiom of the test above, line 107), none when it decodes. */
const issuesFor = (input: unknown) => {
  const error = Exit.findErrorOption(Schema.decodeUnknownExit(BenchSpec, STRICT)(input));
  return error._tag === 'Some' ? issuesOf(error.value.issue) : [];
};

test('a spec defaults its variables and its llama-bench flags (#175)', () => {
  const spec = Schema.decodeUnknownSync(BenchSpec, STRICT)(base);
  expect(spec.env).toEqual({});
  expect(spec.benchArgs).toEqual([]);
});

test('benchArgs refuses what llama-webui sets, a flag with its own field and a list of values (#175)', () => {
  const issues = (benchArgs: string[]) => issuesFor({ ...base, benchArgs });
  expect(issues(['--numa', 'distribute', '--prio', '-1'])).toEqual([]);
  expect(issues(['--output=csv'])).toEqual([
    { path: ['benchArgs', '0'], message: '--output is set by llama-webui for every llama-bench run' },
  ]);
  expect(issues(['--poll', '50', '--threads', '8'])).toEqual([
    { path: ['benchArgs', '2'], message: '--threads: use the -t field' },
  ]);
  expect(issues(['--poll', '0,50'])).toEqual([
    { path: ['benchArgs', '1'], message: 'one value only: a list would run several tests' },
  ]);
});

test('a variable whose name is not a shell name is refused (#175)', () => {
  expect(issuesFor({ ...base, env: { 'A-B': '1' } })).toEqual([
    { path: ['env', 'A-B'], message: 'invalid variable name “A-B”' },
  ]);
});

test('a spec stored before env and benchArgs still decodes (#175)', () => {
  const stored = { kind: 'bench', modelPath: '/m/a.gguf', mmprojPath: null, profileId: null, p: 512, n: 128, r: 3,
    params: {}, serverArgs: [] };
  const spec = Schema.decodeUnknownSync(StoredBenchSpec)(stored);
  expect(spec.env).toEqual({});
  expect(spec.benchArgs).toEqual([]);
});
```

`sweep.test.ts`: the same two "defaults" and "stored before" tests on `SweepSpec` and `StoredSweepSpec`.
`profile.test.ts`: `ProfileInput` with `env: { 'A-B': '1' }` gives the issue `invalid variable name “A-B”` at
`['env', 'A-B']`. Use the issue helper each file already has (`issuesOf` of `api/errors.ts`).

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm exec vitest run packages/webui-shared/src/bench.test.ts packages/webui-shared/src/sweep.test.ts packages/webui-shared/src/profile.test.ts`
Expected: FAIL (`benchArgs` is an unknown key, `env` undefined).

- [ ] **Step 3: Implement**

`benchArgIssue` checks, in this order: a managed flag (the part before `=`), a flag of `BY_FLAG`, then a `,` anywhere
in the argument. `ProfileInput.env` takes `EnvVars` and keeps its description and default. Export the new names from
`index.ts`.

- [ ] **Step 4: Run the tests, then the type check**

Run: the command of Step 2, then `pnpm check`
Expected: PASS; `pnpm check` lists the places that build a `BenchSpec` without the new keys
(`app/server/bench/http.ts:138`, `BenchRunner.ts:636`, tests). Fix each by passing the keys through; Task 2 gives them
their values.

- [ ] **Step 5: Update `developers/shared.mdx`, then commit**

```bash
git add packages/webui-shared app/server site/content/developers/shared.mdx
git commit -m "feat(bench): Environment variables and free llama-bench flags in the run and sweep specs (#175)"
```

### Task 2: Server (commands, environment, sweep items, created profile)

**Files:**

- Modify: `app/server/bench/execute.ts:65-112,253-264`, `http.ts:123-151`, `BenchRunner.ts:634-650`,
  `toProfile.ts:40-64`
- Create: `app/server/bench/toProfile.test.ts`
- Test: `app/server/bench/execute.test.ts`, `BenchRunner.test.ts`
- Docs: `site/content/developers/server/bench.mdx` (fields table, environment order, both commands, sweep spec)

**Interfaces:**

- Consumes: `spec.env`, `spec.benchArgs` (Task 1).
- Produces:
  - `runEnv(source: Option.Option<Profile>, spec: BenchSpec): Record<string, string>` in `execute.ts`: the source
    profile's variables under the run's. `settings.env` stays under both (`buildCommand` for a server run, the spread
    at `execute.ts:263` for llama-bench).
  - llama-bench argv: `…, ...benchArgs(spec.params), ...spec.benchArgs`.
  - A sweep's items and its validation runs carry the sweep's `env` and `benchArgs`.
  - `profileInputOf` returns `env: { ...source.env, ...run.spec.env }`.

- [ ] **Step 1: Write the failing tests**

```ts
// execute.test.ts, in describe('execute')
it.live("a bench run's variables win over its profile's and the settings' (#175)", () =>
  fresh((model) =>
    Effect.gen(function* () {
      yield* useFake({ port: yield* freePort, env: { FAKE_BENCH_OOM: '1', FAKE_BENCH_STEP_MS: '10' } });
      const profileId = yield* profileWith({ env: { FAKE_BENCH_OOM: '1' } });
      const spec = yield* specOf({ kind: 'bench', modelPath: model, profileId, r: 1, env: { FAKE_BENCH_OOM: '0' } });
      const { result } = yield* executed(spec);
      assert.strictEqual(result.status, 'ok');
    }),
  ),
);

it.effect('a bench command ends with the free llama-bench flags (#175)', () =>
  fresh((model) =>
    Effect.gen(function* () {
      yield* useFake({ port: yield* freePort });
      const spec = yield* specOf({ kind: 'bench', modelPath: model, params: { t: 8 },
        benchArgs: ['--numa', 'distribute'] });
      const command = yield* commandOf(spec);
      assert.isTrue(Str.endsWith('-t 8 --numa distribute')(command.display));
    }),
  ),
);

it.effect("a server command gets the run's variables over its profile's (#175)", () =>
  fresh((model) =>
    Effect.gen(function* () {
      yield* useFake({ port: yield* freePort, env: { A: 'settings', B: 'settings' } });
      const profileId = yield* profileWith({ env: { A: 'profile', C: 'profile' } });
      const spec = yield* specOf({ kind: 'server', modelPath: model, profileId, env: { C: 'run' } });
      const command = yield* commandOf(spec);
      assert.deepStrictEqual(Option.map(command.server, (cmd) => cmd.env), Option.some({ A: 'profile', B: 'settings', C: 'run' }));
    }),
  ),
);
```

`toProfile.test.ts` (pure, no layer): `profileInputOf` on a run whose spec has `env: { B: 'run' }` and a source
profile with `env: { A: 'p', B: 'p' }` returns `env: { A: 'p', B: 'run' }`; with no source it returns `{ B: 'run' }`.

`BenchRunner.test.ts`, next to the existing sweep tests and with their helpers: a sweep created with
`benchArgs: ['--poll', '0']` and `env: { X: '1' }` stores both on each queued item, and `validate` stores them on its
`server` runs together with the sweep's `serverArgs`. Names end with `(#175)`.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm exec vitest run app/server/bench/execute.test.ts app/server/bench/toProfile.test.ts app/server/bench/BenchRunner.test.ts -t '#175'`
Expected: FAIL.

- [ ] **Step 3: Implement**

`runEnv` replaces the two `Option.match(source, …)` of `execute.ts:80` and `:263`. In `http.ts` and `BenchRunner.ts`
the destructuring of the sweep's spec gains `env` and `benchArgs`.

- [ ] **Step 4: Run the bench suite**

Run: `pnpm exec vitest run app/server/bench`
Expected: PASS.

- [ ] **Step 5: Update `developers/server/bench.mdx`, then commit**

```bash
git add app/server/bench site/content/developers/server/bench.mdx
git commit -m "feat(bench): Run variables and free llama-bench flags reach both tools and a sweep's items (#175)"
```

### Task 3: Shared editors in `app/src/components/args/`

**Files:**

- Move: `app/src/features/profiles/{ArgsEditor.tsx,argsText.ts,highlight.tsx}` to `app/src/components/args/`
- Create: `app/src/components/args/EnvEditor.tsx`
- Modify: `app/src/features/profiles/ProfileForm.tsx:24-28,166-189`, `draft.ts:2`,
  `app/src/features/settings/fields.tsx:6-7`, `site/src/landing/sections/ArgsEditorDemo.tsx:44` (the path in its
  comment)

**Interfaces:**

- Produces:

```ts
interface ArgsEditorProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Default 6. */
  rows?: number;
  /** Default: the profile's three-line example. */
  placeholder?: string;
  /** Why an argument is refused. Default: a reserved flag (`reservedFlagMessage`). */
  issue?: (arg: string) => Option.Option<string>;
  /** `false`: no completion, no help, no unknown-flag warning (llama-bench has no catalog). Default `true`. */
  catalog?: boolean;
}

interface EnvEditorProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Shown under the field when the text parses. */
  hint: string;
  placeholder?: string;
}
```

`ArgsEditor` lists each refused argument with the message `issue` gives, where it lists reserved flags today.
`EnvEditor` is the block of `ProfileForm.tsx:172-189` (the `CodeTextarea`, `highlightEnv`, the parse error or the
hint).

- [ ] **Step 1: Move the three files and fix the imports**
- [ ] **Step 2: Add the props to `ArgsEditor`, write `EnvEditor`, use it in `ProfileForm`**

The profile form keeps its hint: `One variable per line, KEY=value. Added to the variables of Settings, which they
override.`

- [ ] **Step 3: Verify nothing moved for the profile form**

Run: `pnpm check && pnpm lint && pnpm exec vitest run app/src`
Expected: PASS, no warning.

- [ ] **Step 4: Commit**

```bash
git add app/src site/src/landing/sections/ArgsEditorDemo.tsx
git commit -m "refactor(web): Move the arguments and variables editors to components/args (#175)"
```

### Task 4: Benchmark form

**Files:**

- Modify: `app/src/lib/bench.ts:27-179`, `app/src/features/bench/BenchForm.tsx:277-293`
- Test: `app/src/lib/bench.test.ts`
- Docs: `site/content/docs/benchmark.mdx` (form table, the two paragraphs under it at lines 75-81)

**Interfaces:**

- Consumes: `ArgsEditor`, `EnvEditor` (Task 3); `serverArgIssue`, `benchArgIssue` (Task 1).
- Produces: `BenchForm.benchArgs: string` and `BenchForm.env: string` (both `''` in `EMPTY_FORM`); `formFromSpec`
  accepts optional `benchArgs` and `env` (a run's spec has them, a profile's draft does not). `specFromForm` always
  sends both keys: the body expected by "run posts the spec and stopServer and adds the run"
  (`bench.test.ts:101`) gains `benchArgs: []` and `env: {}`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the llama-bench flags and the variables go to the spec and come back from a run (#175)', () => {
  const form = { ...EMPTY_FORM, modelPath: '/m/a.gguf', benchArgs: '--numa distribute\n--prio 2', env: 'A=1\nB=x=y' };
  const built = specFromForm(form);
  if (!('spec' in built)) throw new Error('expected a spec');
  expect(built.spec.benchArgs).toEqual(['--numa', 'distribute', '--prio', '2']);
  expect(built.spec.env).toEqual({ A: '1', B: 'x=y' });
  const spec = Schema.decodeUnknownSync(BenchSpec)(built.spec);
  expect(formFromSpec(spec)).toMatchObject({ benchArgs: '--numa distribute --prio 2', env: 'A=1\nB=x=y' });
});

test('a variable without = or with a bad name is an error on its field and no spec (#175)', () => {
  expect(specFromForm({ ...EMPTY_FORM, env: 'NOPE' })).toEqual({ field: 'env', error: 'line 1: expected KEY=value' });
  expect(specFromForm({ ...EMPTY_FORM, env: 'A-B=1' })).toEqual({
    field: 'env',
    error: 'line 1: invalid variable name “A-B”',
  });
});

test('unbalanced quotes in the llama-bench flags are an error on their field (#175)', () => {
  expect(specFromForm({ ...EMPTY_FORM, benchArgs: '--numa "x' })).toMatchObject({ field: 'benchArgs' });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm exec vitest run app/src/lib/bench.test.ts -t '#175'`
Expected: FAIL.

- [ ] **Step 3: Implement the store, then the form**

Three fields replace the textarea of `BenchForm.tsx:277-293`, in this order:

| Label                 | Component                                                                                                      | Hint                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Other server flags    | `ArgsEditor`, `rows={2}`, `issue={serverArgIssue}`                                                             | bench: `Ignored by llama-bench (kept for a server run or a profile).` server: `Passed as-is to llama-server.`          |
| llama-bench flags     | `ArgsEditor`, `rows={2}`, `issue={benchArgIssue}`, `catalog={false}`, placeholder `--numa distribute --prio 2` | bench: `Passed as-is to llama-bench.` server: `Ignored by a server run (kept for a llama-bench run).`                  |
| Environment variables | `EnvEditor`, placeholder `CUDA_VISIBLE_DEVICES=0,1`                                                            | `One variable per line, KEY=value. Added to the variables of Settings and of the source profile, which they override.` |

The server's issues already land on the right field: `fieldOf` returns the spec's key (`benchArgs`, `env`).

- [ ] **Step 4: Run the tests**

Run: `pnpm exec vitest run app/src/lib/bench.test.ts && pnpm check && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Update `docs/benchmark.mdx`, then commit**

The page says: the two new rows of the form table; what a llama-bench flag may not be (set by llama-webui, covered by
a field, a list of values); the order of the variables (Settings, then the source profile, then the run).

```bash
git add app/src site/content/docs/benchmark.mdx
git commit -m "feat(bench): llama-bench flags and environment variables on the Benchmark form (#175)"
```

### Task 5: Tuning page

**Files:**

- Create: `packages/webui-shared/src/args.ts`, `packages/webui-shared/src/args.test.ts`
- Modify: `packages/webui-shared/src/index.ts`, `app/src/lib/tuning.ts:28-82,171-189,217-281`,
  `app/src/features/tuning/actions.ts:18-77`, `app/src/features/tuning/ModelCard.tsx:20-32,122-142`
- Test: `app/src/lib/tuning.test.ts`
- Docs: `site/content/docs/tuning.mdx` (the section at line 38), `site/content/docs/sweeps.mdx` (lines 14-24, 136, 151)

**Interfaces:**

- Consumes: `ArgsEditor`, `EnvEditor` (Task 3); the spec fields (Task 1).
- Produces:

```ts
// packages/webui-shared/src/args.ts
/**
 * `winners` followed by `others` without the flags `winners` set (their values included). `namesOf` gives every name
 * of a flag; without it only `-c` and `--ctx-size` are known as the same flag.
 */
export function mergeFlags(
  winners: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  namesOf?: (flag: string) => ReadonlyArray<string>,
): { readonly args: Array<string>; readonly dropped: Array<string> };
```

`mergeFlags` replaces `mergeArgs` of `actions.ts` (same algorithm: a flag is the part before `=`; the token after a
dropped flag goes with it unless it matches `/^--?[a-z]/i`). `dropped` lists the flags removed from `others`.

Tuning store: `serverArgs` stays; new state `benchArgs: ReadonlyArray<string>` (`[]`) and
`env: Readonly<Record<string, string>>` (`{}`); new actions `setServerArgs(args)`, `setBenchArgs(args)`,
`setEnv(env)`. Each of the three schedules a new plan. `fromProfile(null)` also clears `benchArgs` and `env`;
`fromProfile(id)` leaves them as typed.

The store's private `specBody` (`tuning.ts:171-189`, it reads `get()`) becomes an exported pure function, so the body
of a sweep is tested without a server:

```ts
type SweepForm = Pick<
  TuningState,
  'run' | 'mmprojPath' | 'profileId' | 'preset' | 'base' | 'space' | 'serverArgs' | 'benchArgs' | 'env' | 'estimate' | 'includeUnfit'
>;
/** The spec a plan or a launch sends: the state's fields, `-c` from the recommendation when the flags set none. */
export function sweepSpecOf(state: SweepForm, modelPath: string): SweepSpecInput;
```

- [ ] **Step 1: Write the failing tests**

```ts
// args.test.ts
test('the winners replace the same flags of the others, values included (#175)', () => {
  expect(mergeFlags(['-c', '32768', '--numa', 'distribute'], ['--jinja', '--ctx-size=8192', '--numa', 'isolate', '--prio', '-1'])).toEqual({
    args: ['-c', '32768', '--numa', 'distribute', '--jinja', '--prio', '-1'],
    dropped: ['--ctx-size', '--numa'],
  });
});

test('a flag is recognised under each name the catalog gives it (#175)', () => {
  const namesOf = (flag: string) => (flag === '-fa' || flag === '--flash-attn' ? ['-fa', '--flash-attn'] : [flag]);
  expect(mergeFlags(['-fa', 'on'], ['--flash-attn', 'off', '--jinja'], namesOf)).toEqual({
    args: ['-fa', 'on', '--jinja'],
    dropped: ['--flash-attn'],
  });
});
```

```ts
// tuning.test.ts
test('a sweep carries the typed server flags, llama-bench flags and variables (#175)', () => {
  const state = {
    ...useTuning.getState(),
    run: { name: 'night', p: 512, n: 128, r: 3 },
    serverArgs: ['--jinja'],
    benchArgs: ['--numa', 'distribute'],
    env: { A: '1' },
  };
  expect(sweepSpecOf(state, '/m/a.gguf')).toMatchObject({
    name: 'night',
    modelPath: '/m/a.gguf',
    serverArgs: ['--jinja'],
    benchArgs: ['--numa', 'distribute'],
    env: { A: '1' },
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm exec vitest run packages/webui-shared/src/args.test.ts app/src/lib/tuning.test.ts -t '#175'`
Expected: FAIL.

- [ ] **Step 3: Implement `mergeFlags`, the store, the actions**

`profileFromEstimate`: `args: mergeFlags(e.serverArgs, serverArgs, namesOf).args` and
`env: { ...(origin?.env ?? {}), ...env }`. `benchFromEstimate` passes `benchArgs` and `env` to `formFromSpec`.
`namesOf` comes from the flag catalog of `useFlags` (`flagOf(catalog, flag)?.names`), `[flag]` when it has none.

- [ ] **Step 4: Replace the read-only block of `ModelCard.tsx:122-142`**

Three editors, always shown, each with a text draft committed to the store when it parses (the `useDraft` idiom this
file already uses for its paths):

| Label                 | Component                                                            | Under it                                                                                                               |
| --------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Other server flags    | `ArgsEditor`, `rows={2}`, `issue={serverArgIssue}`                   | `Carried over to the server validation and the created profile.` then the three notes below, when they apply           |
| llama-bench flags     | `ArgsEditor`, `rows={2}`, `issue={benchArgIssue}`, `catalog={false}` | `Passed to every llama-bench run of the sweep.`                                                                        |
| Environment variables | `EnvEditor`                                                          | `One variable per line, KEY=value. Added to the variables of Settings and of the source profile, which they override.` |

Notes under the server flags: the existing "-c from the recommendation…" (`addedCtx`), the existing "Ignored by
llama-bench: …", and a new one when `mergeFlags(estimate.serverArgs, serverArgs, namesOf).dropped` is not empty:
`Replaced by the recommendation in the created profile: <flags>`.

- [ ] **Step 5: Run the tests**

Run: `pnpm exec vitest run packages/webui-shared/src/args.test.ts app/src/lib/tuning.test.ts && pnpm check && pnpm lint`
Expected: PASS.

- [ ] **Step 6: Update `docs/tuning.mdx` and `docs/sweeps.mdx`, then commit**

```bash
git add packages/webui-shared app/src site/content/docs
git commit -m "feat(tuning): Editable server flags, llama-bench flags and environment variables for a sweep (#175)"
```

### Task 6: Contract golden and end-to-end check

**Files:**

- Modify: `app/server/contract/golden.json` (generated), `app/server/contract/cases.ts:310,411` if a hand-written case
  must show the new fields

- [ ] **Step 1: Regenerate the golden and read its diff**

Run: `UPDATE_GOLDEN=1 pnpm exec vitest run app/server/contract/contract.test.ts && git diff --stat app/server/contract/golden.json`
Expected: only `env` and `benchArgs` appear, in the bench and sweep replies and in their schemas of
`/api/openapi.json`.

- [ ] **Step 2: Run everything**

Run: `pnpm lint && pnpm check && pnpm test && pnpm site:build && pnpm --dir site check-links`
Expected: all green; `pnpm check 2>&1 | grep -c 'effect('` prints `0`.

- [ ] **Step 3: Check on the running app (`http://192.168.0.20:7860`)**

- A llama-bench run with `--numa distribute` and `GGML_SCHED_DEBUG=1`: its stored command ends with the flag, its
  spec shows the variable, "Restart" refills both fields.
- `--threads 8` in the llama-bench flags: the form says `--threads: use the -t field`.
- A sweep with a llama-bench flag and a variable: each item's command has the flag; "Validate" runs a server with the
  typed server flags; "Create profile" on an item gives a profile with the variable.

- [ ] **Step 4: Commit the golden**

```bash
git add app/server/contract
git commit -m "test(contract): Bench and sweep specs with env and benchArgs (#175)"
```
