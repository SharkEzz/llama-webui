import type { Diagnostic } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { Program, Span } from './ast.ts';
import { checkRunExpr } from './checker.ts';
import type { Stage1Context } from './context.ts';
import { evaluate, type RunView, steps } from './eval.ts';
import { formatExpr } from './format.ts';
import { scoreOf, writeScore } from './inline.ts';
import { LIMITS } from './limits.ts';
import { parseExpr } from './parser.ts';

const at = (span: Span, message: string): Diagnostic => ({ message, severity: 'error', ...span });

/**
 * The score as a source that reads the run only: its `let`s written out, what it reads of the machine and the model
 * replaced by its value on `context` (`writeScore`). It must read back: at most `LIMITS.sourceChars` characters, and
 * no deeper than the parser reads.
 */
export const scoreSource = (o: {
  readonly program: Program;
  readonly context: Stage1Context;
}): Result.Result<string, Diagnostic> =>
  Result.flatMap(writeScore(o), (expr) => {
    const text = formatExpr(expr);
    const span = scoreOf(o.program).span;
    if (text.length > LIMITS.sourceChars) {
      return Result.fail(
        at(span, `the score is longer than ${LIMITS.sourceChars} characters once its lets are written out`),
      );
    }
    return Option.match(Arr.head(parseExpr(text).diagnostics), {
      onNone: () => Result.succeed(text),
      onSome: (d) => Result.fail(at(span, `once its lets are written out, ${d.message}`)),
    });
  });

export type ScoreFn = (run: RunView) => number | null;

const unranked: ScoreFn = () => null;

/** The score of a snapshot. A source that does not compile, or that reads anything but the run, scores null. */
export const scoreFn = (source: string): ScoreFn => {
  const parsed = parseExpr(source);
  if (Option.isNone(parsed.expr) || parsed.diagnostics.length > 0) return unranked;
  const expr = parsed.expr.value;
  if (checkRunExpr(expr).length > 0) return unranked;
  return (run) => {
    const r = evaluate({ expr, scope: { context: {}, run, lets: new Map(), steps: steps() } });
    // A run that is not a finite number (never one the bench stores) has no score either
    return Result.isSuccess(r) && typeof r.success === 'number' && Number.isFinite(r.success) ? r.success : null;
  };
};
