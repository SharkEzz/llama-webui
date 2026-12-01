import { Array as Arr, Option, Record as Rec, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { builtinPreset, builtinPresets } from './builtinPresets.ts';
import { compile, shadowing } from './checker.ts';
import { resolveObjective } from './resolve.ts';
import { CONTEXT } from './testing/context.ts';
import { CHECK, CHECK_EXPECTED, EXAMPLE, expectedOf, PINS } from './testing/sources.ts';

const messages = (source: string) => Arr.map(compile(source).diagnostics, (d) => d.message);

describe('compile', () => {
  it('the example checks', () => {
    const c = compile(EXAMPLE);
    assert.deepStrictEqual(c.diagnostics, []);
    assert.isTrue(c.ok);
    assert.deepStrictEqual([c.name, c.description], ['Coding agent', 'Long prompts on a machine with several cards']);
  });

  it.each([
    ['ctxTarget = estimate.ctx', 'ctxTarget is set before the estimate: it cannot read estimate'],
    ['ub = tg', 'ub is set before the run: it cannot read tg'],
    ['sweep ub = [tg]', 'sweep is set before the run: it cannot read tg'],
    ['score = tg + estimate.ncmoe', 'the score cannot read the estimate: it cannot read estimate'],
    ['let n = estimate.ctx\nscore = tg * n', 'the score cannot read the estimate: n reads estimate'],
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
  ])('%s is refused: %s', (lines, message) => {
    assert.deepStrictEqual(messages(`preset "x"\n${lines}`), [message]);
  });

  it.each([
    ['score = tg + estimate.ctx', 'the score cannot read the estimate: it cannot read estimate'],
    [
      'score = sum(gpus map freeMib * tg)',
      'the score cannot keep a list for the ranking: reduce it to a number first (count, sum, first…)',
    ],
    [
      'let big = gpus where totalMib > 16000\nscore = sum(big map totalMib * tg)',
      'the score cannot keep a list for the ranking: reduce it to a number first (count, sum, first…)',
    ],
    ['score = tg - kvBytes(ctx, f16) / gib(1)', 'kvBytes reads model: in the score it cannot take a value of the run'],
    ['score = tg + vramPeakMib', 'vramPeakMib may be unknown: give it a value with ?? or test it with known'],
    [
      'score = count([tg, first(gpus).pcieGen ?? 0, 1] where it > 0) + sum([first(gpus).pcieGen] map (it ?? tg))',
      'the score cannot keep a list of numbers that may be unknown for the ranking: reduce it to a number first (count, sum, first…)',
    ],
    [
      'score = if has(if tg > 1 then "-fa" else "--jinja") then tg else pp',
      'has reads software: in the score it cannot take a value of the run',
    ],
  ])('%s: %s (#176)', (line, message) => {
    assert.strictEqual(compile(`preset "x"\n${line}`).diagnostics[0]?.message, message);
  });

  it('a frozen part of the score is refused at the name of its let in the score (#176)', () => {
    const c = compile('preset "x"\nlet big = gpus where totalMib > 16000\nscore = sum(big map totalMib * tg)');
    assert.deepStrictEqual(
      Arr.map(c.diagnostics, (d) => [d.line, d.column, d.length]),
      [[3, 13, 3]],
    );
  });

  it('a score that reads the machine through numbers has no diagnostic (#176)', () => {
    assert.deepStrictEqual(
      compile('preset "x"\nlet big = gpus where totalMib > 16000\nscore = tg * count(big)').diagnostics,
      [],
    );
    // A value that may be unknown on the left of ?? is kept for the ranking: it is written as its value or the right side
    assert.deepStrictEqual(
      compile('preset "x"\nscore = (first(gpus where backend == "Vulkan").pcieGen ?? tg) + pp').diagnostics,
      [],
    );
  });

  it('a program without a preset statement is refused on line 1', () => {
    const c = compile('ub = 512\n');
    assert.isFalse(c.ok);
    assert.deepStrictEqual(
      Arr.map(c.diagnostics, (d) => [d.line, d.column, d.message]),
      [[1, 1, 'a preset needs a name: preset "…"']],
    );
  });

  it('the diagnostics of the parser and of the checker come in source order', () => {
    const c = compile('preset "x"\nub = gpuz\nctxMin = = 1\nplacement = 1\n');
    assert.deepStrictEqual(
      Arr.map(c.diagnostics, (d) => d.line),
      [2, 3, 4],
    );
  });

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

  it.each([
    [
      'ub = first(gpus).pcieGen',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'placement = if first(gpus).p2p then wide else auto',
      'first(gpus).p2p may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'ub = if first(gpus).pcieGen == 4 then 1 else 2',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    [
      'ub = -first(gpus).pcieGen',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    ['ub = first(gpus).pcieGen ?? "a"', 'expected a number', 'error'],
    ['ub = first(gpus).nope ?? 1', 'first(gpus) has no field nope', 'error'],
    ['let a = 1 ?? 2\nub = a', '?? has no effect: 1 is always known', 'warning'],
    [
      'let k = known(cpu.model)\nplacement = if k then wide else auto',
      'known has no effect: cpu.model is always known',
      'warning',
    ],
  ])('%s: a value that may be unknown (#176)', (line, message, severity) => {
    const d = compile(`preset "x"\n${line}`).diagnostics;
    assert.deepStrictEqual(
      Arr.map(d, (x) => [x.message, x.severity]),
      [[message, severity]],
    );
  });

  it.each([
    ['ub = it', 'it is the item of where, map and sort by: there is none here', 'error'],
    ['ub = count(gpus where totalMib)', 'expected a boolean', 'error'],
    ['ub = count(gpus sort by p2p ?? false)', 'expected a number or a string', 'error'],
    ['ub = sum(gpus map pcieGen)', 'sum: expected a list of numbers', 'error'],
    [
      'ub = count(gpus where pcieGen == 4)',
      'pcieGen may be unknown: give it a value with ?? or test it with known',
      'error',
    ],
    ['ub = count(cpu where true)', 'where: expected a list', 'error'],
    ['ub = count(gpus map nope)', 'unknown name or value “nope”', 'error'],
    [
      'let name = "a"\nub = count(gpus where name == "a")',
      "name is the item's field here, not the let of line 2",
      'warning',
    ],
  ])('%s: a list operation (#176)', (line, message, severity) => {
    const d = compile(`preset "x"\n${line}`).diagnostics;
    assert.deepStrictEqual(
      Arr.map(d, (x) => [x.message, x.severity]),
      [[message, severity]],
    );
  });

  it('a builtin that reads the software is of the first stage (#176)', () => {
    assert.deepStrictEqual(compile('preset "x"\nub = if has("--jinja") then 512 else 1024').diagnostics, []);
    assert.deepStrictEqual(
      Arr.map(compile('preset "x"\nub = has(1)').diagnostics, (d) => d.message),
      ['has: expected a string'],
    );
    assert.deepStrictEqual(
      Arr.map(compile('preset "x"\nub = if versionAtLeast("b1") then 1 else 2').diagnostics, (d) => d.message),
      ['versionAtLeast: expected a number'],
    );
  });

  it('kvBytes takes a cache type (#176)', () => {
    assert.deepStrictEqual(
      Arr.map(compile('preset "x"\nub = kvBytes(8192, wide)').diagnostics, (d) => d.message),
      ['kvBytes: expected f32, f16, bf16, f8_e4m3, q8_0, q4_0, q4_1, iq4_nl, q5_0 or q5_1'],
    );
  });

  it('a field that hides a root is named with the root (#176)', () => {
    assert.strictEqual(
      shadowing({ field: 'gpus', line: Option.none() }),
      "gpus is the item's field here, not the root gpus",
    );
    assert.strictEqual(
      shadowing({ field: 'n', line: Option.some(3) }),
      "n is the item's field here, not the let of line 3",
    );
  });

  it('a field that hides a let is reported once per statement (#176)', () => {
    const d = compile('preset "x"\nlet id = "a"\nub = count(gpus where id == "a" and id != "b")').diagnostics;
    assert.deepStrictEqual(
      Arr.map(d, (x) => x.message),
      ["id is the item's field here, not the let of line 2"],
    );
  });

  it('a field read inside an operation inside another on the same fields is a warning, once (#176)', () => {
    const told = (source: string) => messages(`preset "x"\n${source}`);
    // Meant as "the largest card": both sides read the inner card
    assert.deepStrictEqual(told('ub = 1 + count(gpus where count(gpus where totalMib > it.totalMib) == 0)'), [
      'totalMib is the field of the innermost item here: an operation inside another cannot read the outer item',
    ]);
    assert.deepStrictEqual(told('ub = 1 + count(gpus where count(devices where id == "x" and id != "y") > 0)'), [
      'id is the field of the innermost item here: an operation inside another cannot read the outer item',
    ]);
    // A field the outer item alone has cannot be read either: an error that says why
    assert.deepStrictEqual(told('ub = 1 + count(gpus where count(range(1, 3) where it > totalMib) > 0)'), [
      'totalMib is a field of the outer item: an operation inside another cannot read the outer item',
    ]);
    // A chain, and an inner body that reads it alone: nothing to tell
    assert.deepStrictEqual(told('ub = 1 + count(gpus where totalMib > 0 where freeMib > 0 map totalMib)'), []);
    assert.deepStrictEqual(told('ub = 1 + count(gpus where count(gpus where it.totalMib > 16000) > 1)'), []);
  });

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
    // The run's roots come last, in their order
    assert.deepStrictEqual(
      compile('preset "x"\nscore = (draftAcceptPct ?? 0) + (vramPeakMib ?? 0) + pp * count(gpus)').reads,
      ['gpus', 'pp', 'vramPeakMib', 'draftAcceptPct'],
    );
  });

  it('a sweep that reads the context is not dynamic, an objective that does is (#176)', () => {
    assert.isFalse(compile('preset "x"\nsweep ub = [512] when count(gpus) > 1').dynamic);
    assert.isTrue(compile('preset "x"\nlet n = count(gpus)\nub = 512 * n').dynamic);
    assert.isFalse(compile('preset "x"\nlet n = count(gpus)\nub = 512').dynamic);
  });

  it.each([
    ['pin x = 1', 'unknown field “x”'],
    ['pin sm = 4', 'expected none, layer, row or tensor'],
    ['pin t = estimate.t', 'pin is set before the estimate: it cannot read estimate'],
    ['pin t = 4 when estimate.ok', 'pin is set before the estimate: it cannot read estimate'],
    ['flag "--jinja" = true', 'expected a number or a string'],
    ['flag "jinja"', 'a flag is written as on the command line: "--jinja"'],
    ['flag "-c" = 4096', '-c: the context is set by ctxTarget and ctxMin'],
    ['flag "--ctx-size" = 4096', '--ctx-size: the context is set by ctxTarget and ctxMin'],
    ['flag "--port" = 1', '--port is managed by llama-webui (use the profile fields)'],
    ['flag "-ngl" = 99', '-ngl: use the -ngl field'],
    ['env "1A" = 1', 'invalid variable name “1A”'],
    ['env "A" = tg', 'env is set before the run: it cannot read tg'],
    ['flag "--a"\nflag "--a"', 'flag --a is already set on line 2'],
    ['env "A" = 1\nenv "A" = 2', 'env A is already set on line 2'],
    ['pin t = 1\npin t = 2', 'pin t is already set on line 2'],
    ['pin t = 4 when 1', 'expected a boolean'],
    ['pin ngl = auto', undefined],
    ['pin dev = ["CUDA0"] when first(gpus).p2p ?? false', undefined],
    ['flag "--x" = 1 when tg > 1', 'flag is set before the run: it cannot read tg'],
    ['sweep ub = [512] when tg > 1', 'sweep is set before the run: it cannot read tg'],
    ['sweep ub = [512] when 1', 'expected a boolean'],
    ['flag "--x" = gpus', 'expected a number or a string'],
    [
      'env "A" = first(gpus).pcieGen',
      'first(gpus).pcieGen may be unknown: give it a value with ?? or test it with known',
    ],
  ])('%s: pin, flag, env and when (#176)', (line, message) =>
    assert.strictEqual(compile(`preset "x"\n${line}`).diagnostics[0]?.message, message),
  );

  it('each reference program gives its diagnostics, at their place', () => {
    assert.isAbove(Rec.size(CHECK), 9);
    Arr.forEach(Rec.toEntries(CHECK), ([name, source]) => {
      const expected = Rec.get(CHECK_EXPECTED, name);
      assert.isTrue(Option.isSome(expected), `${name}.expected.json`);
      assert.deepStrictEqual(
        Arr.map(compile(source).diagnostics, expectedOf),
        Option.getOrThrow(expected).diagnostics,
        name,
      );
    });
  });
});

describe('compile types', () => {
  const statement = <T extends string>(c: ReturnType<typeof compile>, tag: T) =>
    Arr.findFirst(c.program.statements, (st) => st._tag === tag).pipe(Option.getOrThrow);

  it('every typed expression has its type, a let its type (#193)', () => {
    const c = compile('preset "x"\nlet n = count(gpus)\nub = n * 2\n');
    const local = statement(c, 'Let');
    const objective = statement(c, 'Objective');
    assert.strictEqual(local._tag, 'Let');
    assert.strictEqual(objective._tag, 'Objective');
    if (local._tag !== 'Let' || objective._tag !== 'Objective') return;
    assert.deepStrictEqual(c.types.get(local.expr), { _tag: 'Number' });
    assert.deepStrictEqual(c.types.get(objective.expr), { _tag: 'Number' });
    assert.deepStrictEqual(c.letTypes.get('n'), { _tag: 'Number' });
  });

  it('an expression after an error has no type (#193)', () => {
    const c = compile('preset "x"\nlet s = "a" * 2\nub = 1\n');
    const local = statement(c, 'Let');
    if (local._tag !== 'Let') return assert.fail('no let');
    assert.isFalse(c.types.has(local.expr));
    assert.strictEqual(c.letTypes.size, 0);
  });
});
