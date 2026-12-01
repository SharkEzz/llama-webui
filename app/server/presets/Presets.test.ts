import { assert, layer } from '@effect/vitest';
import type { Preset } from '@llama-webui/shared';
import { Array as Arr, Effect, Layer, Option, String as Str } from 'effect';
import { SqlClient } from 'effect/sql';
import * as Db from '../db/Db.ts';
import { Presets } from './Presets.ts';
import { PresetsRepo } from './PresetsRepo.ts';

/** The service on a new in-memory database per test, with its client for what a test stores itself. */
const Fresh = Presets.layer.pipe(Layer.provideMerge(PresetsRepo.layer), Layer.provideMerge(Db.layerAt(':memory:')));

const source = (name: string, body = 'ub = 512') => `preset "${name}"\n${body}\n`;
const pick = (p: Preset) => ({ slug: p.slug, name: p.name });

layer(Fresh, { buildPerTest: true })('Presets', (it) => {
  it.effect('the five shipped presets come first, then the others by name (#176)', () =>
    Effect.gen(function* () {
      const presets = yield* Presets;
      yield* presets.create(source('Zebra'));
      yield* presets.create(source('alpha'));
      const list = yield* presets.list;
      assert.deepStrictEqual(
        Arr.map(list, (p) => p.slug),
        ['chat', 'agent', 'context', 'fit', 'big', 'alpha', 'zebra'],
      );
      assert.deepStrictEqual(Arr.map(list, (p) => p.origin).slice(0, 6), [
        'shipped',
        'shipped',
        'shipped',
        'shipped',
        'shipped',
        'local',
      ]);
    }),
  );

  it.effect('names collide whatever their case, with a shipped name too, and slugs never do (#176)', () =>
    Effect.gen(function* () {
      const presets = yield* Presets;
      assert.strictEqual((yield* presets.create(source('coding agent'))).slug, 'coding-agent');
      assert.strictEqual((yield* Effect.flip(presets.create(source('Coding Agent'))))._tag, 'PresetNameTaken');
      assert.strictEqual((yield* Effect.flip(presets.create(source('responsive chat'))))._tag, 'PresetNameTaken');
      assert.strictEqual((yield* presets.create(source('Coding-Agent'))).slug, 'coding-agent-2');
      assert.strictEqual((yield* presets.create(source('chat'))).slug, 'chat-2');
      assert.strictEqual((yield* presets.create(source('🎯'))).slug, 'preset');
      const long = yield* Effect.flip(presets.create(source(Str.repeat(81)('n'))));
      assert.strictEqual(
        long._tag === 'PresetInvalid' ? long.diagnostics[0]?.message : '',
        "a preset's name is at most 80 characters",
      );
    }),
  );

  it.effect('a rename keeps the slug, and a copy of a copy finds a free name (#176)', () =>
    Effect.gen(function* () {
      const presets = yield* Presets;
      const a = yield* presets.create(source('A'));
      const b = yield* presets.update({ slug: a.slug, source: source('B') });
      assert.deepStrictEqual(pick(b), { slug: 'a', name: 'B' });
      const copy = yield* presets.duplicate('agent');
      assert.deepStrictEqual(pick(copy), { slug: 'agent-rag-copy', name: 'Agent & RAG (copy)' });
      assert.strictEqual(copy.origin, 'local');
      assert.strictEqual((yield* presets.duplicate('agent')).name, 'Agent & RAG (copy 2)');
      assert.strictEqual((yield* presets.duplicate(copy.slug)).name, 'Agent & RAG (copy) (copy)');
    }),
  );

  it.effect('a shipped preset is read-only (#176)', () =>
    Effect.gen(function* () {
      const presets = yield* Presets;
      assert.strictEqual(
        (yield* Effect.flip(presets.update({ slug: 'chat', source: source('X') })))._tag,
        'PresetReadOnly',
      );
      assert.strictEqual((yield* Effect.flip(presets.remove('chat')))._tag, 'PresetReadOnly');
      assert.strictEqual((yield* Effect.flip(presets.remove('nope')))._tag, 'PresetNotFound');
    }),
  );

  it.effect(
    'an imported preset is held to the list, when it comes and when it is edited; its copy is free (#176)',
    () =>
      Effect.gen(function* () {
        const presets = yield* Presets;
        const refused = yield* Effect.flip(presets.importFile(source('In', 'flag "--alias" = "x"')));
        assert.deepStrictEqual(refused._tag === 'PresetNotAllowed' ? refused.refusals : [], [
          { kind: 'flag', name: '--alias', message: '--alias is not a flag an imported preset can set' },
        ]);
        const kept = yield* presets.importFile(source('In', 'flag "--jinja"'));
        assert.strictEqual(kept.origin, 'file');
        assert.strictEqual((yield* presets.importFile(source('In', 'flag "--jinja"'))).name, 'In (copy)');
        assert.strictEqual(
          (yield* Effect.flip(presets.update({ slug: kept.slug, source: source('In', 'env "LLAMA_ARG_ALIAS" = "x"') })))
            ._tag,
          'PresetNotAllowed',
        );
        const mine = yield* presets.duplicate(kept.slug);
        assert.strictEqual(
          (yield* presets.update({ slug: mine.slug, source: source('Mine', 'flag "--alias" = "x"') })).origin,
          'local',
        );
        assert.isTrue((yield* presets.use(kept.slug)).held);
        assert.isFalse((yield* presets.use(mine.slug)).held);
      }),
  );

  it.effect('a stored source that no longer compiles is listed with its error and cannot be used (#176)', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO tuning_presets(slug, name, source, origin, created_at, updated_at)
        VALUES ('old', 'Old', ${'preset "Old"\nub = nope(1)'}, 'local', 1, 1)`;
      const presets = yield* Presets;
      const list = yield* presets.list;
      const old = Arr.findFirst(list, (p) => p.slug === 'old');
      assert.strictEqual(Option.getOrThrow(old).diagnostics[0]?.severity, 'error');
      assert.strictEqual((yield* Effect.flip(presets.use('old')))._tag, 'PresetInvalid');
      assert.strictEqual((yield* presets.duplicate('old')).name, 'Old (copy)');
    }),
  );
});
