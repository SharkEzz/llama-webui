import { Array as Arr, Option, Record as Rec } from 'effect';
import { assert, describe, it } from 'vitest';
import { format, formatExpr, formatSource } from './format.ts';
import { parse, parseExpr } from './parser.ts';
import { SYNTAX, withoutSpans } from './testing/sources.ts';

const expr = (source: string) => Option.getOrThrow(parseExpr(source).expr);

describe('format', () => {
  it('keeps the parentheses that precedence and associativity need, and only those', () => {
    assert.strictEqual(formatExpr(expr('1 - (2 - 3) * -4')), '1 - (2 - 3) * -4');
    assert.strictEqual(formatExpr(expr('(1 * 2) + (3)')), '1 * 2 + 3');
    assert.strictEqual(formatExpr(expr('not (a and b) or c')), 'not (a and b) or c');
    assert.strictEqual(formatExpr(expr('(a < b) == (c<d)')), '(a < b) == (c < d)');
    assert.strictEqual(formatExpr(expr('(if a then 1 else 2) + -(-3)')), '(if a then 1 else 2) + - -3');
    assert.strictEqual(formatExpr(expr('(a + b).c . d')), '(a + b).c.d');
    assert.strictEqual(formatExpr(expr('"a \\"b\\" \\\\ c"')), '"a \\"b\\" \\\\ c"');
  });

  it.each([
    'let a = gpus where totalMib >= 16000 map freeMib\n',
    'let b = gpus map (if p2p ?? false then 1 else 0)\n',
    'let c = gpus sort by -totalMib map id\n',
    'let d = gpus map (devices where id == "x")\n',
    'let e = (gpus where true).id\n',
    'let f = count(gpus where it.p2p ?? false) + 1\n',
  ])('%s keeps its form: list operations (#176)', (source) => {
    assert.strictEqual(format(parse(source).program), source);
  });

  it.each([
    'pin sm = tensor when count(gpus) > 1\n',
    'flag "--jinja"\n',
    'flag "--numa" = "distribute" when cpu.numaNodes > 1\n',
    'env "GGML_CUDA_P2P" = 1\n',
    'sweep ub = [512, 2048] when estimate.ok\n',
    'pin t = if a then 1 else 2 when b\n',
    'flag "--x" when if a then b else c\n',
  ])('%s keeps its form: pin, flag, env and when (#176)', (source) => {
    assert.strictEqual(format(parse(source).program), source);
  });

  it('list operations are left associative (#176)', () => {
    assert.strictEqual(
      format(parse('let c = (gpus sort by -totalMib) map id').program),
      'let c = gpus sort by -totalMib map id\n',
    );
    assert.strictEqual(formatExpr(expr('a ?? b where c')), 'a ?? b where c');
    assert.strictEqual(formatExpr(expr('a ?? (b where c)')), 'a ?? (b where c)');
  });

  it('?? binds looser than or and groups to the right (#176)', () => {
    assert.strictEqual(formatExpr(expr('(a ?? 0) + 1')), '(a ?? 0) + 1');
    assert.strictEqual(formatExpr(expr('a ?? (b ?? c)')), 'a ?? b ?? c');
    assert.strictEqual(formatExpr(expr('(a ?? b) ?? c')), '(a ?? b) ?? c');
    assert.strictEqual(formatExpr(expr('a or b ?? c and d')), 'a or b ?? c and d');
    assert.strictEqual(formatExpr(expr('a ?? (if b then 1 else 2)')), 'a ?? (if b then 1 else 2)');
  });

  it('writes one statement per line and ends with a newline, without the comments', () => {
    assert.strictEqual(
      format(parse('# x\npreset   "p"  # y\n\nub=512\nsweep ub=[1,2]').program),
      'preset "p"\nub = 512\nsweep ub = [1, 2]\n',
    );
  });

  it('format then parse is the identity on every reference program', () => {
    assert.isAbove(Rec.size(SYNTAX), 4);
    Arr.forEach(Rec.toEntries(SYNTAX), ([name, source]) => {
      const { program } = parse(source);
      const again = parse(format(program));
      assert.deepStrictEqual(again.diagnostics, [], name);
      assert.deepStrictEqual(withoutSpans(again.program), withoutSpans(program), name);
    });
  });
});

describe('formatSource', () => {
  it('keeps comments, full-line and trailing, and a # inside a string (#176)', () => {
    assert.strictEqual(
      formatSource('# head\nub   =  512 # big\nflag "-a#b"=1\n'),
      '# head\nub = 512 # big\nflag "-a#b" = 1\n',
    );
  });

  it('collapses blank lines and ends with one newline (#176)', () => {
    assert.strictEqual(formatSource('\n\nub = 1\n\n\n\nscore = tg'), 'ub = 1\n\nscore = tg\n');
  });

  it('keeps a line that does not read as written (#176)', () => {
    assert.strictEqual(formatSource('ub = if then  \nscore=tg\n'), 'ub = if then\nscore = tg\n');
  });

  it('drops a BOM and carriage returns (#176)', () => {
    assert.strictEqual(formatSource('\uFEFFub = 1\r\nscore = tg\r\n'), 'ub = 1\nscore = tg\n');
  });

  it('is idempotent and keeps the program, on every syntax program (#176)', () => {
    assert.isAbove(Rec.size(SYNTAX), 4);
    Arr.forEach(Rec.toEntries(SYNTAX), ([name, source]) => {
      const once = formatSource(source);
      assert.strictEqual(formatSource(once), once, name);
      assert.deepStrictEqual(withoutSpans(parse(once).program), withoutSpans(parse(source).program), name);
    });
  });
});
