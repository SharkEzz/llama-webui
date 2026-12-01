import { type BenchParams, CACHE_TYPES, FLASH_ATTN, SPLIT_MODES } from '@llama-webui/shared';
import { Record as Rec } from 'effect';
import type { ObjectiveName } from './ast.ts';
import { listOf, NUMBER, STRING, symbols, type Type } from './types.ts';

/** What a statement accepts: any of these types. */
export type Target = ReadonlyArray<Type>;

/** The type each objective expects (its range is checked on its value, `resolve`). */
export const OBJECTIVE_TARGETS: Readonly<Record<ObjectiveName, Target>> = {
  ctxTarget: [NUMBER, symbols(['unlimited'])],
  ctxMin: [NUMBER],
  kvPreferred: [symbols(['f16', 'q8_0'])],
  ub: [NUMBER],
  placement: [symbols(['auto', 'wide'])],
  ramOverflow: [symbols(['refuse', 'allow'])],
};

/**
 * The type of one value of each field of `BenchParams`: `sweep FIELD` takes a list of it, and its values are then
 * decoded with `BENCH_FIELDS[FIELD]`. `ngl` takes numbers only: a list holds values of one type, and `all` or `auto`
 * would make it two.
 */
export const FIELD_TARGETS: Readonly<Record<keyof BenchParams, Type>> = {
  ngl: NUMBER,
  ot: listOf(STRING),
  ncmoe: NUMBER,
  dev: listOf(STRING),
  ts: listOf(NUMBER),
  sm: symbols(SPLIT_MODES),
  fa: symbols(FLASH_ATTN),
  ctk: symbols(CACHE_TYPES),
  ctv: symbols(CACHE_TYPES),
  t: NUMBER,
  b: NUMBER,
  ub: NUMBER,
};

/** What `pin FIELD` accepts: one value of the field, `ngl` also taking `all` and `auto`. */
export const PIN_TARGETS: Readonly<Record<keyof BenchParams, Target>> = {
  ...Rec.map(FIELD_TARGETS, (t): Target => [t]),
  ngl: [NUMBER, symbols(['all', 'auto'])],
};
