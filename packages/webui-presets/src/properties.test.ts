import { Array as Arr, Result } from 'effect';
import { assert, describe, it } from 'vitest';
import { compile } from './checker.ts';
import { format } from './format.ts';
import { parse } from './parser.ts';
import { resolveEmits, resolveObjective, resolvePins, resolveSpace, snapshot } from './resolve.ts';
import { scoreFn } from './score.ts';
import { CONTEXT } from './testing/context.ts';
import { randomSyntax, randomText } from './testing/generate.ts';

const SEEDS = Arr.range(1, 500);
const RUN = { pp: 1000, tg: 50, ctx: 8192, vramPeakMib: 4096, draftAcceptPct: null };

/** Everything a source goes through, none of which may throw. */
const everything = (source: string): void => {
  const preset = compile(source);
  resolveObjective({ preset, context: CONTEXT });
  resolveSpace({ preset, context: CONTEXT });
  resolvePins({ preset, context: CONTEXT });
  resolveEmits({ preset, context: CONTEXT });
  const snap = snapshot({ id: 'x', preset, context: CONTEXT });
  if (Result.isSuccess(snap)) scoreFn(snap.success.score)(RUN);
  scoreFn(source)(RUN);
};

describe('properties', () => {
  it('any text compiles and resolves without throwing', () => {
    for (const seed of SEEDS) {
      const text = randomText(seed);
      assert.doesNotThrow(() => everything(text), undefined, undefined, text);
      const program = format(randomSyntax(seed));
      assert.doesNotThrow(() => everything(program), undefined, undefined, program);
    }
  });

  it('format then parse is the identity on generated programs', () => {
    for (const seed of SEEDS) {
      const text = format(randomSyntax(seed));
      const parsed = parse(text);
      assert.deepStrictEqual(parsed.diagnostics, [], text);
      assert.strictEqual(format(parsed.program), text);
    }
  });
});
