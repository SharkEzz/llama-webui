import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, Result, String as Str } from 'effect';
import { assert, describe, it } from 'vitest';
import { builtinPreset } from './builtinPresets.ts';
import { compile } from './checker.ts';
import type { Stage1Context } from './context.ts';
import { resolveEmits, resolveObjective, resolvePins, resolveSpace, snapshot } from './resolve.ts';
import { scoreFn } from './score.ts';
import { CONTEXT, NO_GPU } from './testing/context.ts';
import { EXAMPLE, PINS, RESOLVE, RESOLVE_EXPECTED, SYNTAX } from './testing/sources.ts';

/** The failures of a source: of the objective, the pins, the space, the emits, then of the snapshot. */
const failures = (source: string): ReadonlyArray<Diagnostic> => {
  const preset = compile(source);
  const objective = resolveObjective({ preset, context: CONTEXT });
  if (Result.isFailure(objective)) return objective.failure;
  const pins = resolvePins({ preset, context: CONTEXT });
  if (Result.isFailure(pins)) return pins.failure;
  const space = resolveSpace({ preset, context: CONTEXT });
  if (Result.isFailure(space)) return space.failure;
  const emits = resolveEmits({ preset, context: CONTEXT });
  if (Result.isFailure(emits)) return emits.failure;
  const snap = snapshot({ id: 'x', preset, context: CONTEXT });
  return Result.isFailure(snap) ? snap.failure : [];
};

/** The arguments and the variables a preset emits (its entries are the same flags, one by one). */
const argsOf = (emits: ReturnType<typeof resolveEmits>) => {
  const { flags, env } = Result.getOrThrow(emits);
  return { flags, env };
};

/**
 * The programs the docs show, each from `testdata/syntax/`: the developer page (`site/content/developers/presets.mdx`)
 * and the guide (`site/content/docs/guides/presets.mdx`, the `guide-*` files).
 */
const DOC_EXAMPLES = [
  'example',
  'pins',
  'unknown',
  'docs-lists',
  'docs-score',
  ...Arr.sort(Arr.filter(Rec.keys(SYNTAX), Str.startsWith('guide-')), Str.Order),
];

/** What a source resolves to on `CONTEXT`, as `testdata/resolve/*.expected.json` writes it. */
const resolved = (source: string): unknown => {
  const preset = compile(source);
  const diagnostics = failures(source);
  if (diagnostics.length > 0) return { diagnostics: Arr.map(diagnostics, (d) => [d.line, d.column, d.message]) };
  const snap = Result.getOrThrow(snapshot({ id: 'x', preset, context: CONTEXT }));
  const { pins, flags, env } = preset.emits;
  // The pins and what the preset emits only for a preset that has any: the older files keep their keys
  const emitting = pins.length + flags.length + env.length > 0;
  return {
    objective: Result.getOrThrow(resolveObjective({ preset, context: CONTEXT })),
    space: Result.getOrThrow(resolveSpace({ preset, context: CONTEXT })),
    score: snap.score,
    ...(emitting
      ? {
          pins: Result.getOrThrow(resolvePins({ preset, context: CONTEXT })),
          emits: argsOf(resolveEmits({ preset, context: CONTEXT })),
        }
      : {}),
  };
};

describe('resolve', () => {
  it('the guide shows its examples (#176)', () => {
    assert.isAbove(DOC_EXAMPLES.length, 5);
  });

  it.each(DOC_EXAMPLES)('the example %s of the docs compiles without an error and resolves (#176)', (name) => {
    const source = SYNTAX[name] ?? '';
    assert.isNotEmpty(source, name);
    assert.deepStrictEqual(
      Arr.filter(compile(source).diagnostics, (d) => d.severity === 'error'),
      [],
    );
    assert.deepStrictEqual(failures(source), []);
  });

  it('a snapshot keeps the score with its lets written out', () => {
    const p = compile('preset "x"\nctxMin = 4096\nlet fast = tg * 2\nlet w = 0.7\nscore = w * pp + (1 - w) * fast');
    assert.deepStrictEqual(Result.getOrThrow(snapshot({ id: 'x', preset: p, context: CONTEXT })), {
      id: 'x',
      name: 'x',
      ctxMin: 4096,
      // What reads no root of the run is written as its value: 1 - 0.7 as JavaScript computes it
      score: '0.7 * pp + 0.30000000000000004 * (tg * 2)',
    });
    // Without a score, a preset scores generation
    const bare = compile('preset "y"');
    assert.strictEqual(Result.getOrThrow(snapshot({ id: 'y', preset: bare, context: CONTEXT })).score, 'tg');
  });

  it('a snapshot whose lets would write out a huge score fails instead of building it (#176)', () => {
    const lets = Arr.map(Arr.range(1, 40), (i) => `let a${i} = a${i - 1} + a${i - 1}`);
    const p = compile(Arr.join(['preset "x"', 'let a0 = tg', ...lets, 'score = a40'], '\n'));
    assert.deepStrictEqual(p.diagnostics, []);
    const r = snapshot({ id: 'x', preset: p, context: CONTEXT });
    assert.match(Result.isFailure(r) ? (r.failure[0]?.message ?? '') : '', /longer than 65536 characters/);
  });

  it('a score that reads a long chain of lets fails instead of overflowing the stack (#176)', () => {
    const lets = Arr.join(
      Arr.makeBy(2000, (i) => `let a${i + 1} = a${i} + 1`),
      '\n',
    );
    const p = compile(`preset "x"\nlet a0 = tg\n${lets}\nscore = a2000\n`);
    assert.deepStrictEqual(p.diagnostics, []);
    const r = snapshot({ id: 'x', preset: p, context: CONTEXT });
    assert.isTrue(Result.isFailure(r));
    assert.match(Result.isFailure(r) ? (r.failure[0]?.message ?? '') : '', /nested too deeply/);
  });

  const score = (source: string, context: Stage1Context = CONTEXT) =>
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
    ['score = if has("--nope") or tg > 10 then tg else pp', 'if tg > 10 then tg else pp'],
    ['score = if has("--jinja") or tg > 10 then tg else pp', 'tg'],
    ['score = if has("--nope") and tg > 10 then tg else pp', 'pp'],
    [
      'score = if tg > 10 then tg else (if has("--jinja") or tg > 5 then pp else 1 / count([]))',
      'if tg > 10 then tg else pp',
    ],
    ['score = sum(gpus map totalMib map it / 1000) * tg', '48.178 * tg'],
    ['score = sum([pp, tg] map it * count(gpus))', 'sum([pp, tg] map it * 3)'],
    ['score = if tg > 1 and cpu.model == "AMD Ryzen 5 9600X" then tg else pp', 'if tg > 1 and true then tg else pp'],
    ['let n = tg * 2\nlet m = n + count(gpus)\nscore = m + n', 'tg * 2 + 3 + tg * 2'],
    ['score = tg * (if versionAtLeast(12000) then 2 else 1)', 'tg * 2'],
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
    const p = compile(
      `preset "x"\nlet names = range(1, 1024) map "${Str.repeat(80)('n')}"\nscore = tg + count(names where it == cpu.model and tg > 0)`,
    );
    assert.deepStrictEqual(p.diagnostics, []);
    const r = snapshot({ id: 'x', preset: p, context: CONTEXT });
    assert.match(Result.isFailure(r) ? (r.failure[0]?.message ?? '') : '', /longer than 65536 characters/);
  });

  it('a score that reads a long chain of lets of the machine keeps their value (#176)', () => {
    const lets = Arr.join(
      Arr.makeBy(2000, (i) => `let a${i + 1} = a${i} + 1`),
      '\n',
    );
    const p = compile(`preset "x"\nlet a0 = count(gpus)\n${lets}\nscore = tg * a2000\n`);
    assert.deepStrictEqual(p.diagnostics, []);
    assert.strictEqual(Result.getOrThrow(snapshot({ id: 'x', preset: p, context: CONTEXT })).score, 'tg * 2003');
  });

  it('a preset that does not compile fails with its own diagnostics', () => {
    const p = compile('preset "x"\nub = nope');
    assert.deepStrictEqual(resolveObjective({ preset: p, context: CONTEXT }), Result.fail(p.diagnostics));
    assert.deepStrictEqual(resolveSpace({ preset: p, context: CONTEXT }), Result.fail(p.diagnostics));
  });

  it.each([
    ['ctxTarget = 32768.5', 'ctxTarget: expected a whole number'],
    ['ctxMin = 0', 'ctxMin: at least 256'],
    ['ctxMin = 65536', 'ctxMin is above ctxTarget (32768)'],
    ['sweep ncmoe = [-1]', 'ncmoe: at least 0'],
    ['ub = count(gpus) / (count(gpus) - 3)', 'division by zero'],
  ])('%s fails the resolution on its line: %s (#176)', (line, message) => {
    const d = failures(`preset "x"\n${line}`);
    assert.deepStrictEqual(
      Arr.map(d, (x) => [x.line, x.message]),
      [[2, message]],
    );
  });

  it('every failure of a stage is reported, not only the first', () => {
    const r = resolveObjective({ preset: compile('preset "x"\nctxMin = 0\nub = 0'), context: CONTEXT });
    assert.deepStrictEqual(
      Arr.map(Result.isFailure(r) ? r.failure : [], (d) => [d.line, d.message]),
      [
        [2, 'ctxMin: at least 256'],
        [3, 'ub: at least 1'],
      ],
    );
  });

  it('a let that fails is reported once, and what reads it is not reported again', () => {
    const d = failures('preset "x"\nlet n = 1 / (count(gpus) - 3)\nub = n\nctxMin = n * 1024');
    assert.deepStrictEqual(
      Arr.map(d, (x) => [x.line, x.message]),
      [[2, 'division by zero']],
    );
  });

  it('a let that fails behind a branch not taken fails nothing (#176)', () => {
    const p = compile('preset "x"\nlet share = 48000 / count(gpus)\nub = if count(gpus) == 0 then 512 else share');
    assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: NO_GPU })).ub, 512);
    assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: CONTEXT })).ub, 16000);
  });

  it('a let that fails is reported once, at its own expression, when two statements read it (#176)', () => {
    const p = compile('preset "x"\nlet share = 48000 / count(gpus)\nlet twice = share * 2\nub = share\nctxMin = twice');
    const r = resolveObjective({ preset: p, context: NO_GPU });
    assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => [d.line, d.column, d.message]) : [], [
      [2, 19, 'division by zero'],
    ]);
  });

  it('a let that fails and that nothing reads fails nothing (#176)', () => {
    const p = compile(
      'preset "x"\nlet share = 48000 / count(gpus)\nlet unused = 1 / 0\nub = if count(gpus) == 0 then 512 else share',
    );
    assert.deepStrictEqual(
      Arr.map(p.diagnostics, (d) => [d.message, d.severity]),
      [['unused is never read', 'warning']],
    );
    assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: NO_GPU })).ub, 512);
    assert.strictEqual(Result.getOrThrow(resolveObjective({ preset: p, context: CONTEXT })).ub, 16000);
  });

  it('a preset that asks too much of the evaluator fails with one diagnostic (#176)', () => {
    const p = compile('preset "x"\nlet n = sum(range(1, 1000) map sum(range(1, 1000) map it))\nub = n\nctxMin = n');
    const r = resolveObjective({ preset: p, context: CONTEXT });
    assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => d.message) : [], [
      'the preset takes more than 100000 steps to evaluate',
    ]);
  });

  it('a preset pins parameters and emits flags and variables, each under its guard (#176)', () => {
    const preset = compile(PINS);
    assert.deepStrictEqual(preset.diagnostics, []);
    assert.deepStrictEqual(Result.getOrThrow(resolvePins({ preset, context: CONTEXT })), { sm: 'tensor', t: 6 });
    assert.deepStrictEqual(argsOf(resolveEmits({ preset, context: CONTEXT })), {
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

  it("a flag's value cannot be a flag a preset cannot set, a variable's value is free (#176)", () => {
    const odd = { ...CONTEXT, model: { ...CONTEXT.model, name: '--model' } };
    const preset = compile(
      'preset "x"\nflag "--jinja" = model.name\nflag "--verbose" = "--ctx-size=4096"\nflag "--alias" = "-ngl"\nflag "--temp" = -1\nenv "NOTE" = model.name',
    );
    const r = resolveEmits({ preset, context: odd });
    assert.deepStrictEqual(Result.isFailure(r) ? Arr.map(r.failure, (d) => d.message) : [], [
      '--jinja: its value cannot be a flag (--model is managed by llama-webui (use the profile fields))',
      '--verbose: its value cannot be a flag (--ctx-size: the context is set by ctxTarget and ctxMin)',
      '--alias: its value cannot be a flag (-ngl: use the -ngl field)',
    ]);
    const fine = compile('preset "x"\nflag "--temp" = -1\nflag "--numa" = "distribute"\nenv "NOTE" = "--model"');
    assert.deepStrictEqual(argsOf(resolveEmits({ preset: fine, context: CONTEXT })), {
      flags: ['--temp', '-1', '--numa', 'distribute'],
      env: { NOTE: '--model' },
    });
  });

  it('a guard that fails fails its statement, and a preset that does not compile pins and emits nothing (#176)', () => {
    const preset = compile('preset "x"\npin t = 4 when 1 / 0 > 0\nflag "--jinja" when 1 / 0 > 0');
    const pins = resolvePins({ preset, context: CONTEXT });
    assert.deepStrictEqual(Result.isFailure(pins) ? Arr.map(pins.failure, (d) => d.message) : [], ['division by zero']);
    const emits = resolveEmits({ preset, context: CONTEXT });
    assert.deepStrictEqual(Result.isFailure(emits) ? Arr.map(emits.failure, (d) => d.message) : [], [
      'division by zero',
    ]);
    const broken = compile('preset "x"\npin t = estimate.t');
    assert.isTrue(Result.isFailure(resolvePins({ preset: broken, context: CONTEXT })));
    assert.isTrue(Result.isFailure(resolveEmits({ preset: broken, context: CONTEXT })));
  });

  it('each reference program resolves to its expected objective, space and score, or diagnostics', () => {
    const sources: Record<string, string> = {
      ...RESOLVE,
      example: EXAMPLE,
      chat: builtinPreset('chat').source,
      agent: builtinPreset('agent').source,
      context: builtinPreset('context').source,
      fit: builtinPreset('fit').source,
      big: builtinPreset('big').source,
    };
    for (const [name, source] of Rec.toEntries(sources)) {
      const expected = Option.getOrThrowWith(Option.fromNullishOr(RESOLVE_EXPECTED[name]), () => new Error(name));
      assert.deepStrictEqual(resolved(source), expected, name);
    }
    assert.strictEqual(Rec.size(RESOLVE_EXPECTED), Rec.size(sources));
  });

  it('the score of the example scores a run', () => {
    const snap = Result.getOrThrow(snapshot({ id: 'x', preset: compile(EXAMPLE), context: CONTEXT }));
    assert.strictEqual(
      scoreFn(snap.score)({ pp: 1000, tg: 50, ctx: 8192, vramPeakMib: null, draftAcceptPct: null }),
      0.7 * 1000 + 0.3 * 50,
    );
  });

  it('a flag comes with its value, one entry per flag (#176)', () => {
    const preset = compile('preset "x"\nflag "--jinja"\nflag "--alias" = "--jinja"\nflag "-np" = 2');
    assert.deepStrictEqual(Result.getOrThrow(resolveEmits({ preset, context: CONTEXT })).entries, [
      { flag: '--jinja', value: null },
      { flag: '--alias', value: '--jinja' },
      { flag: '-np', value: '2' },
    ]);
  });
});
