import { Schema, SchemaTransformation } from 'effect';

/** A row id in a path: a positive integer written in decimal digits. */
export const IdParam: Schema.Codec<number, string> = Schema.String.check(Schema.isPattern(/^\d+$/)).pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)), SchemaTransformation.numberFromString),
);

/** A question's id in a dataset, in a path: letters, digits, `_` and `-` (MMLU-Pro's digits, GPQA's `rec…`). */
export const QuestionIdParam = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));

/** A line number of the log: a non-negative integer written in decimal digits. */
export const SeqParam: Schema.Codec<number, string> = Schema.String.check(Schema.isPattern(/^\d+$/)).pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), SchemaTransformation.numberFromString),
);
