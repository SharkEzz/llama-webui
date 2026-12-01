import { around, CACHE_TYPES, computeBytes, type Diagnostic, deviceSets, GiB, kvBytes, MiB } from '@llama-webui/shared';
import { Array as Arr, Option, Result } from 'effect';
import type { Span } from './ast.ts';
import type { PresetContext } from './context.ts';
import { CTX_MAX, LIMITS, UB_MAX } from './limits.ts';
import { equals, isList, isSym, type Value } from './values.ts';

/** What a builtin is given: its values (checked by the checker), the context, and the place of the call. */
export interface CallSite {
  readonly args: ReadonlyArray<Value>;
  readonly context: Partial<PresetContext>;
  readonly span: Span;
}

type Builtin = (call: CallSite) => Result.Result<Value, Diagnostic>;

const failAt = (span: Span, message: string): Result.Result<never, Diagnostic> =>
  Result.fail({ message, severity: 'error', ...span });

const num = (v: Value | undefined): number => (typeof v === 'number' ? v : Number.NaN);
const list = (v: Value | undefined): ReadonlyArray<Value> => (isList(v) ? v : []);
const strings = (v: Value | undefined): ReadonlyArray<string> =>
  Arr.filter(list(v), (x): x is string => typeof x === 'string');

/** A number result, or a diagnostic at the call when it is not finite. */
const finite =
  (f: (args: ReadonlyArray<number>) => number): Builtin =>
  ({ args, span }) => {
    const n = f(Arr.map(args, num));
    return Number.isFinite(n) ? Result.succeed(n) : failAt(span, 'the result is not a finite number');
  };

/** The builtins, by name (their types and stages: `signatures.ts`). */
export const BUILTINS: Readonly<Record<string, Builtin>> = {
  count: ({ args }) => Result.succeed(list(args[0]).length),
  first: ({ args }) => Result.succeed(Arr.head(list(args[0])).pipe(Option.getOrNull)),
  known: ({ args }) => Result.succeed(args[0] !== null && args[0] !== undefined),
  contains: ({ args }) => {
    const item = args[1];
    return Result.succeed(item !== undefined && Arr.some(list(args[0]), (x) => equals(x, item)));
  },
  min: finite(([a = 0, b = 0]) => Math.min(a, b)),
  max: finite(([a = 0, b = 0]) => Math.max(a, b)),
  round: finite(([a = 0]) => Math.round(a)),
  floor: finite(([a = 0]) => Math.floor(a)),
  ceil: finite(([a = 0]) => Math.ceil(a)),
  clamp: finite(([x = 0, low = 0, high = 0]) => Math.min(Math.max(x, low), high)),
  sum: ({ args, span }) => {
    const total = Arr.reduce(list(args[0]), 0, (n, x) => n + num(x));
    return Number.isFinite(total) ? Result.succeed(total) : failAt(span, 'the result is not a finite number');
  },
  any: ({ args }) => Result.succeed(Arr.some(list(args[0]), (x) => x === true)),
  all: ({ args }) => Result.succeed(Arr.every(list(args[0]), (x) => x === true)),
  range: ({ args, span }) => {
    const [from, to] = Arr.map(args, num);
    if (from === undefined || to === undefined) return failAt(span, 'range takes 2 values');
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return failAt(span, 'range takes whole numbers');
    // Counted before it is built
    if (to - from + 1 > LIMITS.listLength) return failAt(span, `range gives more than ${LIMITS.listLength} values`);
    return Result.succeed(to < from ? [] : Arr.range(from, to));
  },
  gib: finite(([n = 0]) => n * GiB),
  mib: finite(([n = 0]) => n * MiB),
  around: ({ args, span }) => {
    const [n, step, spread] = Arr.map(args, num);
    if (n === undefined || step === undefined || spread === undefined) return failAt(span, 'around takes 3 values');
    if (!(step > 0)) return failAt(span, 'the step of around must be above 0');
    // Counted before it is built: a step of 0.001 over a billion would not fit in memory
    if ((2 * spread) / step + 1 > LIMITS.listLength) {
      return failAt(span, `around gives more than ${LIMITS.listLength} values`);
    }
    return Result.succeed(around({ n, step, span: spread }));
  },
  deviceSets: ({ args, context, span }) =>
    context.gpus === undefined
      ? failAt(span, 'gpus is not known yet')
      : Result.succeed(deviceSets({ current: strings(args[0]), gpus: context.gpus })),
  // K and V of one type, at a context the objective could ask for
  kvBytes: ({ args, context, span }) => {
    const [ctxArg, typeArg = null] = args;
    const ctx = num(ctxArg);
    const type = Arr.findFirst(CACHE_TYPES, (t) => isSym(typeArg) && typeArg.name === t);
    if (context.model === undefined) return failAt(span, 'model is not known yet');
    if (!Number.isInteger(ctx) || ctx < 0 || ctx > CTX_MAX) {
      return failAt(span, `kvBytes: expected a context from 0 to ${CTX_MAX}`);
    }
    if (Option.isNone(type)) return failAt(span, `kvBytes: expected ${Arr.join(CACHE_TYPES, ', ')}`);
    return Result.succeed(kvBytes(context.model, { ctx, kv: { k: type.value, v: type.value } }));
  },
  has: ({ args, context, span }) =>
    context.software === undefined
      ? failAt(span, 'software is not known yet')
      : Result.succeed(typeof args[0] === 'string' && Arr.contains(context.software.flags, args[0])),
  // An unknown build is never recent enough
  versionAtLeast: ({ args, context, span }) => {
    if (context.software === undefined) return failAt(span, 'software is not known yet');
    const build = context.software.build;
    return Result.succeed(build !== null && build >= num(args[0]));
  },
  computeBytes: ({ args, context, span }) => {
    const ub = num(args[0]);
    if (context.model === undefined) return failAt(span, 'model is not known yet');
    if (!Number.isInteger(ub) || ub < 1 || ub > UB_MAX) {
      return failAt(span, `computeBytes: expected a micro-batch from 1 to ${UB_MAX}`);
    }
    return Result.succeed(computeBytes(context.model, ub));
  },
};
