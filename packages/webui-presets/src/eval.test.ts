import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { compile } from './checker.ts';
import type { PresetContext } from './context.ts';
import { evaluate, evaluator, type RunView, steps } from './eval.ts';
import { CONTEXT, HOST_ONLY, NO_GPU } from './testing/context.ts';
import type { Value } from './values.ts';

/** `source` as the value of a `let`, evaluated on `context` (and the run). */
const result = (source: string, context: Partial<PresetContext> = CONTEXT, run?: RunView) => {
  const c = compile(`preset "x"\nlet v = ${source}`);
  // `v is never read`, a warning, is the one diagnostic of a source that checks
  assert.deepStrictEqual(
    Arr.filter(c.diagnostics, (d) => d.severity === 'error'),
    [],
    source,
  );
  const st = c.program.statements[1];
  if (st?._tag !== 'Let') throw new Error('expected the let');
  return evaluate({
    expr: st.expr,
    scope: { context, lets: new Map(), steps: steps(), ...(run === undefined ? {} : { run }) },
  });
};

const value = (source: string, context?: Partial<PresetContext>, run?: RunView): Value => {
  const r = result(source, context, run);
  if (Result.isFailure(r)) throw new Error(r.failure.message);
  return r.success;
};

const failure = (source: string): Diagnostic => {
  const r = result(source);
  if (Result.isSuccess(r)) throw new Error(`${source} gave a value`);
  return r.failure;
};

describe('evaluate', () => {
  it.each([
    ['first(gpus).pcieGen ?? 3', 5],
    ['first(gpus).p2p ?? false', true],
    ['known(first(gpus).pcieWidth)', true],
    ['first(devices).id ?? "none"', 'CUDA0'],
  ])('%s on the development machine (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source), expected);
  });

  it.each([
    ['count(gpus where totalMib >= 16000)', 1],
    ['sum(gpus map freeMib)', 48178],
    ['(gpus sort by totalMib) map id', ['CUDA0', 'CUDA1', 'Vulkan3']],
    ['first(gpus sort by -totalMib).id ?? "none"', 'Vulkan3'],
    ['gpus where backend == "CUDA" map it.pcieWidth ?? 0', [16, 8]],
    ['first(gpus where backend == "Vulkan").pcieGen ?? 3', 3],
    ['all(gpus map p2p ?? false)', false],
    ['any(gpus map known(pcieGen))', true],
    ['known(first(gpus where false))', false],
    ['range(1, 4) map it * it', [1, 4, 9, 16]],
    ['range(3, 1)', []],
    ['devices where role == gpu map id', ['CUDA0', 'CUDA1', 'Vulkan3']],
    ['["b", "a", "c"] sort by it', ['a', 'b', 'c']],
    ['[3, 1, 2] sort by 0', [3, 1, 2]],
    ['[] map it', []],
    // the inner `it` is the inner item
    ['count(gpus where count(gpus where totalMib > it.totalMib) == 0)', 3],
  ])('%s on the development machine: list operations (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source), expected);
  });

  it.each([
    ['kvBytes(8192, f16)', 48 * 4 * 512 * 8192],
    ['kvBytes(8192, q8_0) < kvBytes(8192, f16)', true],
    ['kvBytes(0, f16)', 0],
    ['computeBytes(512)', 512 * (2048 * 4 + 151936 * 4) + 256 * 1024 * 1024],
    ['model.slidingWindow ?? 0', 0],
    ['model.headCountKv', [4]],
  ])('%s: the memory of the model (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source), expected);
  });

  it.each([
    ['has("--jinja")', true],
    ['has("--nope")', false],
    ['versionAtLeast(12000)', true],
    ['versionAtLeast(12119)', true],
    ['versionAtLeast(12120)', false],
    ['contains(software.backends, "CUDA")', true],
    ['software.build ?? 0', 12119],
    ['software.commit ?? ""', '6f1e65437'],
    ['software.version', '1.0.0'],
  ])('%s: the llama.cpp build and its flags (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source), expected);
  });

  it('a binary that cannot be read has no flag and no build (#176)', () => {
    const blind = { ...CONTEXT, software: { ...CONTEXT.software, build: null, commit: null, flags: [] } };
    assert.deepStrictEqual([value('has("--jinja")', blind), value('versionAtLeast(1)', blind)], [false, false]);
  });

  it.each([
    ['kvBytes(-1, f16)', 'kvBytes: expected a context from 0 to 16777216'],
    ['kvBytes(1.5, f16)', 'kvBytes: expected a context from 0 to 16777216'],
    ['kvBytes(16777217, f16)', 'kvBytes: expected a context from 0 to 16777216'],
    ['computeBytes(0)', 'computeBytes: expected a micro-batch from 1 to 65536'],
    ['computeBytes(65537)', 'computeBytes: expected a micro-batch from 1 to 65536'],
  ])('%s fails with a diagnostic: the memory of the model (#176)', (source, message) => {
    assert.strictEqual(failure(source).message, message);
  });

  it.each([
    ['sum(gpus map freeMib)', 0],
    ['all(gpus map p2p ?? false)', true],
    ['any(gpus map known(pcieGen))', false],
  ])('%s without a card: list operations (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source, NO_GPU), expected);
  });

  it.each([
    ['range(1, 2000)', 'range gives more than 1024 values'],
    ['range(1.5, 3)', 'range takes whole numbers'],
    ['sum(range(1, 1000) map sum(range(1, 1000) map it))', 'the preset takes more than 100000 steps to evaluate'],
  ])('%s fails with a diagnostic (#176)', (source, message) => {
    assert.strictEqual(failure(source).message, message);
  });

  it.each([
    ['first(gpus).pcieGen ?? 3', 3],
    ['known(first(gpus))', false],
    ['first(gpus).pcieGen ?? first(gpus).pcieWidth ?? 1', 1],
  ])('%s without a card (#176)', (source, expected) => {
    assert.deepStrictEqual(value(source, NO_GPU), expected);
  });

  it.each([
    ['1 + 2 * 3', 7],
    ['(1 + 2) * 3', 9],
    ['7 % 4', 3],
    ['-2 - -3', 1],
    ['0.6 * 1000 + 0.4 * 50', 0.6 * 1000 + 0.4 * 50],
    ['if 1 < 2 and not (2 < 1) then 1 else 2', 1],
    ['count([1, 2, 3])', 3],
    ['contains(["a", "b"], "b")', true],
    ['min(2, 3) + max(2, 3)', 5],
    ['clamp(9, 1, 4)', 4],
    ['gib(1) / mib(1)', 1024],
    ['round(2.5)', 3],
    ['floor(-0.5)', -1],
    ['ceil(0.5)', 1],
    ['1 <= 1 and 2 >= 3 or 1 != 2', true],
    ['"a" == "a" and true != false', true],
    ['around(4, 4, 8)', [0, 4, 8, 12]],
    ['[[1], []]', [[1], []]],
  ])('%s gives %s', (source, expected) => {
    assert.deepStrictEqual(value(source), expected);
  });

  it('reads the context', () => {
    assert.strictEqual(value('count(gpus)'), 3);
    assert.strictEqual(value('count(devices)'), 7);
    assert.strictEqual(value('cpu.physicalCores'), 6);
    assert.strictEqual(value('contains(cpu.flags, "avx512f")'), true);
    assert.strictEqual(value('ram.availableBytes > gib(48)'), true);
    assert.strictEqual(value('model.moe'), true);
    assert.deepStrictEqual(value('deviceSets(["CUDA0"])'), [
      ['CUDA0'],
      ['CUDA0', 'CUDA1', 'Vulkan3'],
      ['CUDA0', 'CUDA1'],
      ['Vulkan3'],
    ]);
    assert.deepStrictEqual(value('deviceSets(estimate.dev)', NO_GPU), []);
    assert.deepStrictEqual(value('deviceSets(["BLAS"])', HOST_ONLY), []);
  });

  it('a symbol is a value of its own, equal to the field that holds its name', () => {
    assert.deepStrictEqual(value('if true then f16 else q8_0'), { _tag: 'Symbol', name: 'f16' });
    assert.strictEqual(value('estimate.kv == q8_0'), true);
    assert.strictEqual(value('f16 == estimate.kv'), false);
    assert.strictEqual(value('estimate.verdict != fits'), false);
  });

  it('reads the run, and the lets of its scope', () => {
    assert.strictEqual(
      value('0.5 * pp + tg', CONTEXT, { pp: 1000, tg: 50, ctx: 8192, vramPeakMib: null, draftAcceptPct: null }),
      550,
    );
    const c = compile('preset "x"\nlet n = 2\nlet v = n * ctx');
    const st = c.program.statements[2];
    if (st?._tag !== 'Let') throw new Error('expected the let');
    const r = evaluate({
      expr: st.expr,
      scope: {
        context: {},
        run: { pp: 0, tg: 0, ctx: 4, vramPeakMib: null, draftAcceptPct: null },
        lets: new Map([['n', Result.succeed(2)]]),
        steps: steps(),
      },
    });
    assert.deepStrictEqual(r, Result.succeed(8));
  });

  it('a root the scope does not hold is a diagnostic, not a throw', () => {
    assert.strictEqual(failure('tg + 1').message, 'tg is not known yet');
    const c = compile('preset "x"\nlet v = count(gpus)');
    const st = c.program.statements[1];
    if (st?._tag !== 'Let') throw new Error('expected the let');
    const r = evaluate({ expr: st.expr, scope: { context: {}, lets: new Map(), steps: steps() } });
    assert.deepStrictEqual(Result.isFailure(r) ? r.failure.message : '', 'gpus is not known yet');
  });

  it.each([
    ['1 / 0', 'division by zero', [2, 11]],
    ['5 % 0', 'division by zero', [2, 11]],
    ['1e308 * 10', 'the result is not a finite number', [2, 15]],
    ['around(0, 0.001, 1000000000)', 'around gives more than 1024 values', [2, 9]],
    ['around(4, 0, 8)', 'the step of around must be above 0', [2, 9]],
    ['gib(1e300)', 'the result is not a finite number', [2, 9]],
  ])('%s is a diagnostic: %s (#176)', (source, message, [line, column]) => {
    const d = failure(source);
    assert.deepStrictEqual([d.message, d.line, d.column], [message, line, column]);
  });
});

describe('evaluator', () => {
  it('result evaluates without reporting (#193)', () => {
    const c = compile('preset "x"\nub = 1 / (count(gpus) - count(gpus))');
    const st = c.program.statements[1];
    if (st?._tag !== 'Objective') throw new Error('expected the objective');
    const e = evaluator({ program: c.program, context: CONTEXT, stage: 2 });
    const r = e.result(st.expr);
    assert.deepStrictEqual(Result.isFailure(r) ? r.failure.message : '', 'division by zero');
    assert.deepStrictEqual(e.diagnostics, []);
  });
});
