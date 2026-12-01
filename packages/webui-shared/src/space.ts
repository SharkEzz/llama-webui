// The search space of a sweep, apart from the sweeps: the estimate's reply carries one too (`Estimate.space`).
import { Schema } from 'effect';
import { BENCH_FIELDS } from './bench.ts';

/** A dimension's values: at least one, each under its field's rules. */
const values = <S extends Schema.Top>(field: S) =>
  Schema.optionalKey(Schema.Array(field).check(Schema.isMinLength(1, { message: 'at least one value' })));

/** For each flag, the values to try (strict); missing key = the base value. */
export const SweepSpace = Schema.Struct({
  ngl: values(BENCH_FIELDS.ngl),
  ot: values(BENCH_FIELDS.ot),
  ncmoe: values(BENCH_FIELDS.ncmoe),
  dev: values(BENCH_FIELDS.dev),
  ts: values(BENCH_FIELDS.ts),
  sm: values(BENCH_FIELDS.sm),
  fa: values(BENCH_FIELDS.fa),
  ctk: values(BENCH_FIELDS.ctk),
  ctv: values(BENCH_FIELDS.ctv),
  t: values(BENCH_FIELDS.t),
  b: values(BENCH_FIELDS.b),
  ub: values(BENCH_FIELDS.ub),
}).annotate({
  identifier: 'SweepSpace',
  description:
    'Search space of flag values expanded as a Cartesian product over base. Tensor splits (-ts) only apply when -dev has the matching number of devices (> 1).',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type SweepSpace = typeof SweepSpace.Type;
