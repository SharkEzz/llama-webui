// The estimates, search spaces and rankings of the five presets, frozen in `parity.golden.json` before the presets were
// rewritten in the preset language (#176). `UPDATE_PARITY=1` wrote the golden once; a difference is a defect of the
// code, never a reason to write it again.
import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, layer } from '@effect/vitest';
import { LEGACY_SNAPSHOTS, scoreFn } from '@llama-webui/presets';
import { type BenchRun, PRESET_IDS, type PresetId, rankRuns } from '@llama-webui/shared';
import { Array as Arr, Config, Effect, FileSystem, Path, Record as Rec, Result, Schema } from 'effect';
import { NO_SOFTWARE } from '../testing/tuning.ts';
import { RANKING_RUNS, TUNING_CASES } from '../testing/tuningCases.ts';
import type { EstimateInput } from './estimate.ts';
import { recommend, shippedUse } from './recommend.ts';

const recommendation = (input: Omit<EstimateInput, 'preset' | 'objective'>, preset: PresetId) => {
  const { space, emits, ...estimate } = Result.getOrThrow(
    recommend({ ...input, preset: shippedUse(preset), software: NO_SOFTWARE }),
  );
  // A shipped preset sets nothing beside its objective: the golden predates `emits`
  assert.deepStrictEqual(emits, { pins: {}, flags: [], env: {} });
  return { estimate, space };
};
const ranking = (runs: ReadonlyArray<BenchRun>, preset: PresetId, ctx: number) =>
  Arr.map(rankRuns(runs, { score: scoreFn(LEGACY_SNAPSHOTS[preset].score), ctx }), (r) => ({
    id: r.run.id,
    score: r.score,
    rank: r.rank,
    tie: r.tie,
  }));

/** What a value is once written as JSON and read back (no `undefined` field, no -0). */
const Json = Schema.fromJsonString(Schema.Unknown, { space: 2 });
const asJson = (value: unknown) => Schema.encodeEffect(Json)(value).pipe(Effect.flatMap(Schema.decodeEffect(Json)));

const Golden = Schema.Struct({
  estimates: Schema.Record(Schema.String, Schema.Unknown),
  rankings: Schema.Record(Schema.String, Schema.Unknown),
});

const update = Config.String('UPDATE_PARITY').pipe(
  Config.withDefault(''),
  Effect.map((v) => v !== ''),
);

/** Compares `section` of the golden with `actual`, or writes it with `UPDATE_PARITY=1`. */
const against = Effect.fnUntraced(function* (section: keyof typeof Golden.Type, actual: Record<string, unknown>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(import.meta.dirname, 'parity.golden.json');
  const value = yield* asJson(actual);
  const exists = yield* fs.exists(file);
  const read = fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Golden))));
  if (yield* update) {
    const before = exists ? yield* read : null;
    const text = yield* Schema.encodeEffect(Json)({ estimates: {}, rankings: {}, ...before, [section]: value });
    yield* fs.writeFileString(file, `${text}\n`);
    return;
  }
  if (!exists) return assert.fail('no parity golden: run once with UPDATE_PARITY=1');
  const golden = yield* read;
  assert.deepStrictEqual(value, golden[section]);
});

layer(NodeServices.layer)('parity with the presets written in TypeScript (#176)', (it) => {
  it.effect('every case gives the frozen estimate and search space under every preset', () =>
    against(
      'estimates',
      Rec.fromEntries(
        Arr.flatMap(TUNING_CASES, (c) =>
          Arr.map(PRESET_IDS, (preset) => [`${c.name} · ${preset}`, recommendation(c.input, preset)] as const),
        ),
      ),
    ),
  );

  it.effect('the runs rank as frozen under every preset, at 8192 and at 131072 tokens', () =>
    against(
      'rankings',
      Rec.fromEntries(
        Arr.flatMap(PRESET_IDS, (preset) =>
          Arr.map([8192, 131072], (ctx) => [`${preset} · ${ctx}`, ranking(RANKING_RUNS, preset, ctx)] as const),
        ),
      ),
    ),
  );
});
