import { assert, layer } from '@effect/vitest';
import { ChecksReport, Estimate, PlanResult, TuningHardware as TuningHardwareSchema } from '@llama-webui/shared';
import { Array as Arr, Effect, FileSystem, Option, Record as Rec, Ref, Schema, String as Str } from 'effect';
import { sweepSpec } from '../testing/bench.ts';
import { Busy, failure, Home, MiB, model, noBinary, ok, send, served, u32 } from '../testing/tuningHttp.ts';
import { locksMemory } from './estimate.ts';
import { TuningMemo } from './TuningMemo.ts';

const checksOf = (modelPath: string) =>
  ok(ChecksReport, 'GET', `/api/tuning/checks?model=${encodeURIComponent(modelPath)}`);

const checkOf = (report: ChecksReport, id: string) => Arr.findFirst(report.checks, (c) => c.id === id);

layer(served, { excludeTestServices: true, buildPerTest: true })('/api/tuning over HTTP', (it) => {
  it.effect('the hardware lists no device without llama-bench, and says why', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const hardware = yield* ok(TuningHardwareSchema, 'GET', '/api/tuning/hardware');
      assert.deepStrictEqual(hardware.devices, []);
      assert.isNotNull(hardware.devicesError);
    }),
  );

  it.effect('the estimate, then the disk measure, are kept for the checks of their model', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const path = yield* model('big.gguf', 65 * MiB);
      const before = yield* checksOf(path);
      assert.strictEqual(Option.getOrThrow(checkOf(before, 'kernel.disk-speed')).state, 'unknown');

      const estimate = yield* ok(Estimate, 'POST', '/api/tuning/estimate', { modelPath: path, preset: 'fit' });
      const memo = yield* TuningMemo;
      const kept = yield* memo.estimates.get(path);
      assert.deepStrictEqual(
        Option.map(kept, (e) => [e.ok, e.preset, e.ctx, e.serverArgs]),
        Option.some([estimate.ok, estimate.preset, estimate.ctx, estimate.serverArgs]),
      );

      const speed = yield* ok(
        Schema.Struct({ sampledBytes: Schema.Finite, path: Schema.String }),
        'POST',
        '/api/tuning/disk-speed',
        { modelPath: path },
      );
      assert.strictEqual(speed.path, path);
      assert.isAbove(speed.sampledBytes, 64 * MiB);
      const measured = yield* memo.diskSpeeds.get(path);
      assert.isTrue(Option.isSome(measured));

      const after = yield* checksOf(path);
      const disk = Option.getOrThrow(checkOf(after, 'kernel.disk-speed'));
      assert.isTrue(Str.startsWith('sequential read')(disk.detail), disk.detail);
      // The memlock check follows the estimate kept: it reads `--load-mode mmap+mlock` in its args.
      const memlock = Option.getOrThrow(checkOf(after, 'cpu.memlock'));
      assert.strictEqual(
        memlock.detail === '--load-mode mmap+mlock not recommended here',
        !locksMemory(estimate.serverArgs),
      );
    }),
  );

  it.effect('a llama.cpp that cannot be read leaves the estimate and the plan without its build and flags (#176)', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const path = yield* model('small.gguf');
      const estimate = yield* ok(Estimate, 'POST', '/api/tuning/estimate', { modelPath: path, preset: 'chat' });
      assert.isTrue(estimate.ok);
      const plan = yield* ok(PlanResult, 'POST', '/api/tuning/plan', { spec: sweepSpec({ modelPath: path }) });
      assert.isAbove(plan.items.length, 0);
    }),
  );

  it.effect('an estimate that does not fit is kept too', () =>
    Effect.gen(function* () {
      yield* noBinary;
      // 64 layers of 32 KV heads of 256: ten million tokens of KV cache are terabytes, more than any machine's RAM.
      const path = yield* model('a.gguf', 256 * 1024, {
        'llama.block_count': u32(64),
        'llama.embedding_length': u32(8192),
        'llama.attention.head_count': u32(32),
        'llama.attention.head_count_kv': u32(32),
      });
      const estimate = yield* ok(Estimate, 'POST', '/api/tuning/estimate', {
        modelPath: path,
        preset: 'fit',
        ctx: 10_000_000,
      });
      assert.isFalse(estimate.ok);
      const memo = yield* TuningMemo;
      const kept = yield* memo.estimates.get(path);
      assert.deepStrictEqual(
        Option.map(kept, (e) => e.ok),
        Option.some(false),
      );
    }),
  );

  it.effect('the disk measure is refused while a benchmark runs, before the model is read', () =>
    Effect.gen(function* () {
      const busy = yield* Busy;
      yield* Ref.set(busy, true);
      const refused = yield* failure('POST', '/api/tuning/disk-speed', { modelPath: 'relative.gguf' });
      assert.deepInclude(refused, {
        status: 409,
        _tag: 'BenchRunning',
        message: 'A benchmark is running: the measurement would be skewed',
      });
    }),
  );

  it.effect('estimate, plan and disk speed answer the errors of the model loading', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const home = yield* Home;
      const fs = yield* FileSystem.FileSystem;
      const good = yield* model('a.gguf');
      yield* fs.writeFileString(`${home}/models/bad.gguf`, 'not a gguf');
      // The spec of a plan checks the model's path when it is decoded: a 400 of the request, not of the loading.
      const cases: ReadonlyArray<
        readonly [string, { readonly modelPath: string; readonly mmprojPath?: string }, number, string, string]
      > = [
        ['relative', { modelPath: 'a.gguf' }, 400, 'ModelPathInvalid', 'RequestInvalid'],
        ['not a .gguf', { modelPath: `${home}/models/a.bin` }, 400, 'ModelPathInvalid', 'RequestInvalid'],
        ['missing', { modelPath: `${home}/models/gone.gguf` }, 404, 'ModelNotFound', 'ModelNotFound'],
        ['unreadable', { modelPath: `${home}/models/bad.gguf` }, 422, 'ModelUnreadable', 'ModelUnreadable'],
        [
          'no projector',
          { modelPath: good, mmprojPath: `${home}/models/gone-mmproj.gguf` },
          404,
          'ProjectorNotFound',
          'ProjectorNotFound',
        ],
      ];
      for (const [name, files, status, tag, planTag] of cases) {
        const estimate = yield* failure('POST', '/api/tuning/estimate', { ...files, preset: 'fit' });
        assert.deepStrictEqual([estimate.status, estimate._tag], [status, tag], `estimate: ${name}`);
        const plan = yield* failure('POST', '/api/tuning/plan', { spec: sweepSpec(files) });
        assert.deepStrictEqual([plan.status, plan._tag], [status, planTag], `plan: ${name}`);
      }
      const missing = yield* failure('POST', '/api/tuning/estimate', {
        modelPath: `${home}/models/gone.gguf`,
        preset: 'fit',
      });
      assert.strictEqual(missing.message, 'Model not found');
      const small = yield* failure('POST', '/api/tuning/disk-speed', { modelPath: good });
      assert.deepInclude(small, { status: 400, _tag: 'FileTooSmall', message: 'File too small to measure (0 MiB)' });
      const gone = yield* failure('POST', '/api/tuning/disk-speed', { modelPath: `${home}/models/gone.gguf` });
      assert.deepInclude(gone, { status: 404, _tag: 'ModelNotFound' });
    }),
  );

  it.effect("a model or projector outside the models folder and no profile's is a 403 on every tuning endpoint", () =>
    Effect.gen(function* () {
      yield* noBinary;
      const home = yield* Home;
      const good = yield* model('a.gguf');
      const outside = `${home}/elsewhere/b.gguf`;
      const refused = { status: 403, _tag: 'ModelPathRefused' };
      const cases = [
        { name: 'the model', files: { modelPath: outside } },
        { name: 'the projector', files: { modelPath: good, mmprojPath: outside } },
      ];
      for (const { name, files } of cases) {
        const estimate = yield* failure('POST', '/api/tuning/estimate', { ...files, preset: 'fit' });
        assert.deepInclude(estimate, refused, `estimate, ${name}`);
        const plan = yield* failure('POST', '/api/tuning/plan', { spec: sweepSpec(files) });
        assert.deepInclude(plan, refused, `plan, ${name}`);
      }
      const disk = yield* failure('POST', '/api/tuning/disk-speed', { modelPath: outside });
      assert.deepInclude(disk, refused);
      const checks = yield* failure('GET', `/api/tuning/checks?model=${encodeURIComponent(outside)}`);
      assert.deepInclude(checks, refused);
    }),
  );

  it.effect('an estimate with a missing draft is a 404 (#174)', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const home = yield* Home;
      const good = yield* model('a.gguf');
      const files = { modelPath: good, draftPath: `${home}/models/MTP/gone-mtp.gguf` };
      const estimate = yield* failure('POST', '/api/tuning/estimate', { ...files, preset: 'fit' });
      assert.deepInclude(estimate, { status: 404, _tag: 'DraftNotFound', message: 'Draft model not found' });
      const plan = yield* failure('POST', '/api/tuning/plan', { spec: sweepSpec(files) });
      assert.deepInclude(plan, { status: 404, _tag: 'DraftNotFound', message: 'Draft model not found' });
      const outside = { modelPath: good, draftPath: `${home}/elsewhere/mtp-b.gguf` };
      const refused = yield* failure('POST', '/api/tuning/estimate', { ...outside, preset: 'fit' });
      assert.deepInclude(refused, { status: 403, _tag: 'ModelPathRefused' });
    }),
  );

  it.effect('a plan under a preset whose pins, flags or space fail on this machine is a 422 (#176)', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const modelPath = yield* model('a.gguf');
      const sources = {
        pins: 'pin ngl = -5',
        flags: 'flag "--parallel" = 64 / count(gpus where backend == "Nope")',
        space: 'sweep t = [8 / count(gpus where backend == "Nope")]',
      };
      for (const [name, body] of Rec.toEntries(sources)) {
        const made = yield* send('POST', '/api/tuning/presets', { source: `preset "${name}"\n${body}` });
        assert.strictEqual(made.status, 201);
        const plan = yield* failure('POST', '/api/tuning/plan', {
          spec: { ...sweepSpec({ modelPath }), preset: name },
        });
        assert.deepInclude(plan, { status: 422, _tag: 'PresetInvalid' });
      }
    }),
  );

  it.effect('the checks leave out a model that cannot be read, and take an empty model as none', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const home = yield* Home;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(`${home}/models`);
      yield* fs.writeFileString(`${home}/models/bad.gguf`, 'not a gguf');
      for (const query of [`?model=${encodeURIComponent(`${home}/models/bad.gguf`)}`, '?model=', '']) {
        const report = yield* ok(ChecksReport, 'GET', `/api/tuning/checks${query}`);
        const { warn, ok: fine, unknown, na } = report.summary;
        assert.strictEqual(warn + fine + unknown + na, report.checks.length, query);
      }
    }),
  );

  it.effect('the estimate refuses a ctx out of [512, 10,000,000] and an unknown key', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const path = yield* model('a.gguf');
      const bodies: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
        ['ctx 511', { ctx: 511 }, 'ctx'],
        ['ctx 10,000,001', { ctx: 10_000_001 }, 'ctx'],
        ['ctx 1.5', { ctx: 1024.5 }, 'ctx'],
        ['an unknown key', { extra: 1 }, 'extra'],
        ['a preset that is no slug', { preset: 'No Pe' }, 'preset'],
      ];
      for (const [name, more, path_] of bodies) {
        const refused = yield* failure('POST', '/api/tuning/estimate', { modelPath: path, preset: 'fit', ...more });
        assert.deepStrictEqual([refused.status, refused._tag], [400, 'RequestInvalid'], name);
        assert.deepStrictEqual(refused.paths, [path_], name);
      }
      const bounds = yield* Effect.forEach([512, 10_000_000], (ctx) =>
        send('POST', '/api/tuning/estimate', { modelPath: path, preset: 'fit', ctx }),
      );
      assert.deepStrictEqual(
        Arr.map(bounds, (res) => res.status),
        [200, 200],
      );
    }),
  );

  it.effect('a plan without its spec is a 400 on the path spec; with one, its items', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const refused = yield* failure('POST', '/api/tuning/plan', {});
      assert.deepStrictEqual([refused.status, refused._tag, refused.paths], [400, 'RequestInvalid', ['spec']]);
      const path = yield* model('a.gguf');
      const plan = yield* ok(PlanResult, 'POST', '/api/tuning/plan', {
        spec: sweepSpec({ modelPath: path, space: { t: [1, 2] }, includeUnfit: true }),
      });
      assert.deepStrictEqual(
        Arr.map(plan.items, (item) => item.params.t),
        [1, 2],
      );
    }),
  );

  /** A preset named `name` made here from `body`; its slug. */
  const created = Effect.fnUntraced(function* (name: string, body: string) {
    const res = yield* send('POST', '/api/tuning/presets', { source: `preset "${name}"\n${body}` });
    assert.strictEqual(res.status, 201);
    const { slug } = yield* Schema.decodeUnknownEffect(Schema.Struct({ slug: Schema.String }))(res.json);
    return slug;
  });

  it.effect('an estimate takes any preset, and answers why one does not resolve (#176)', () =>
    Effect.gen(function* () {
      yield* noBinary;
      const path = yield* model('a.gguf');
      const unknown = yield* failure('POST', '/api/tuning/estimate', { modelPath: path, preset: 'nope' });
      assert.deepInclude(unknown, { status: 404, _tag: 'PresetNotFound', message: 'No preset “nope”' });
      const notSlug = yield* failure('POST', '/api/tuning/estimate', { modelPath: path, preset: 'No Pe' });
      assert.deepInclude(notSlug, { status: 400, _tag: 'RequestInvalid' });
      assert.match(notSlug.message, /unknown preset/);
      const failing = yield* created('Failing', 'ub = 512 / count(gpus where backend == "Nope")');
      const res = yield* send('POST', '/api/tuning/estimate', { modelPath: path, preset: failing });
      assert.strictEqual(res.status, 422);
      const invalid = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ _tag: Schema.String, diagnostics: Schema.Array(Schema.Struct({ line: Schema.Int })) }),
      )(res.json);
      assert.strictEqual(invalid._tag, 'PresetInvalid');
      assert.deepStrictEqual(
        Arr.map(invalid.diagnostics, (d) => d.line),
        [2],
      );
      const pinning = yield* created('Pinning', 'pin t = 4');
      const estimate = yield* ok(Estimate, 'POST', '/api/tuning/estimate', { modelPath: path, preset: pinning });
      assert.deepStrictEqual(estimate.emits.pins, { t: 4 });
      assert.strictEqual(estimate.preset, pinning);
    }),
  );
});
