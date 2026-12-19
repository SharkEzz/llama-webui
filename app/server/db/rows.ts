import { Schema } from 'effect';

/** A row that holds only an id: what `RETURNING id` and `SELECT id` give. */
export const IdRow = Schema.Struct({ id: Schema.Int });

/** A row that holds only a count: what `SELECT COUNT(*) AS n` gives. */
export const CountRow = Schema.Struct({ n: Schema.Int });
