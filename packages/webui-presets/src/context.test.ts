import { BENCH_FIELDS, FIELD_ORDER } from '@llama-webui/shared';
import { Array as Arr, Option, Order, Record as Rec, Schema } from 'effect';
import { assert, describe, it } from 'vitest';
import { PresetContext, typeOfSchema } from './context.ts';
import { FIELD_TARGETS } from './targets.ts';
import type { Type } from './types.ts';

/** The type at `path` (a list stands for its items). */
const fieldOf = (t: Type, ...path: ReadonlyArray<string>): Type | undefined =>
  Arr.reduce(path, t as Type | undefined, (at, field) => {
    const record = at?._tag === 'List' ? at.of : at;
    return record?._tag === 'Record' ? record.fields[field] : undefined;
  });

/** Every symbol of a type, its items' included. */
const symbolsOf = (t: Type): ReadonlyArray<string> =>
  t._tag === 'Symbols' ? t.names : t._tag === 'List' ? symbolsOf(t.of) : [];

describe('the context', () => {
  it('the context gives the checker its types', () => {
    const t = typeOfSchema(PresetContext.ast);
    assert.deepStrictEqual(fieldOf(t, 'gpus', 'role'), {
      _tag: 'Symbols',
      names: ['gpu', 'duplicate', 'integrated', 'host'],
    });
    assert.deepStrictEqual(fieldOf(t, 'estimate', 'dev'), { _tag: 'List', of: { _tag: 'String' } });
    assert.deepStrictEqual(fieldOf(t, 'cpu', 'flags'), { _tag: 'List', of: { _tag: 'String' } });
    assert.deepStrictEqual(fieldOf(t, 'ram', 'availableBytes'), { _tag: 'Number' });
    assert.deepStrictEqual(fieldOf(t, 'model', 'moe'), { _tag: 'Boolean' });
    assert.strictEqual(fieldOf(t, 'estimate', 'kv')?._tag, 'Symbols');
  });

  it('a schema node the language has no type for is a mistake of the context', () => {
    assert.throws(() => typeOfSchema(Schema.Unknown.ast), /no type for/);
  });

  it('a field that may be null is optional, and a device has its link and its peer-to-peer (#176)', () => {
    const t = typeOfSchema(PresetContext.ast);
    assert.deepStrictEqual(fieldOf(t, 'gpus', 'pcieGen'), { _tag: 'Optional', of: { _tag: 'Number' } });
    assert.deepStrictEqual(fieldOf(t, 'gpus', 'pcieWidth'), { _tag: 'Optional', of: { _tag: 'Number' } });
    assert.deepStrictEqual(fieldOf(t, 'gpus', 'pcieGenMax'), { _tag: 'Optional', of: { _tag: 'Number' } });
    assert.deepStrictEqual(fieldOf(t, 'gpus', 'pcieWidthMax'), { _tag: 'Optional', of: { _tag: 'Number' } });
    assert.deepStrictEqual(fieldOf(t, 'devices', 'p2p'), { _tag: 'Optional', of: { _tag: 'Boolean' } });
    assert.deepStrictEqual(typeOfSchema(Schema.String.pipe(Schema.NullOr, Schema.NullOr).ast), {
      _tag: 'Optional',
      of: { _tag: 'String' },
    });
  });

  it('every field of BenchParams has a target type, and each symbol it lists decodes with the field', () => {
    assert.deepStrictEqual(Arr.sort(Rec.keys(FIELD_TARGETS), Order.String), Arr.sort(FIELD_ORDER, Order.String));
    for (const field of FIELD_ORDER) {
      for (const name of symbolsOf(FIELD_TARGETS[field])) {
        assert.isTrue(Option.isSome(Schema.decodeUnknownOption(BENCH_FIELDS[field])(name)), `${field}: ${name}`);
      }
    }
  });
});
