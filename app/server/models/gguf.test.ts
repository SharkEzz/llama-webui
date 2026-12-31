import { NodeServices } from '@effect/platform-node';
import { assert, describe, it, layer } from '@effect/vitest';
import { Array as Arr, Effect, FileSystem, Layer, Path, Record } from 'effect';
import { type FakeTensor, type KvValue, writeGguf } from '../testing/gguf.ts';
import { type ParsedShard, parseModel } from './gguf.ts';
import { GgufReader } from './GgufReader.ts';

const u32 = (value: number): KvValue => ({ type: 'u32', value });
const str = (value: string): KvValue => ({ type: 'string', value });

const DENSE_KV: Record<string, KvValue> = {
  'general.architecture': str('llama'),
  'general.name': str('Tiny'),
  'general.file_type': u32(15),
  'llama.block_count': u32(2),
  'llama.embedding_length': u32(64),
  'llama.attention.head_count': u32(4),
  'llama.attention.head_count_kv': u32(2),
  'llama.context_length': u32(4096),
  'llama.vocab_size': u32(100),
};
const DENSE_TENSORS: FakeTensor[] = [
  { name: 'token_embd.weight', shape: [64, 100], bytes: 6400 },
  { name: 'blk.0.attn_q.weight', shape: [64, 64], bytes: 4096 },
  { name: 'blk.0.ffn_up.weight', shape: [64, 128], bytes: 8192 },
  { name: 'blk.1.attn_q.weight', shape: [64, 64], bytes: 4096 },
  { name: 'blk.1.ffn_up.weight', shape: [64, 128], bytes: 8192 },
  { name: 'output_norm.weight', shape: [64], bytes: 64 },
  { name: 'output.weight', shape: [64, 100], bytes: 6400 },
];

/** A folder of the test's own, removed at its end, and a way to write a GGUF in it. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'lw-gguf-' });
  /** Writes `name` under the folder and gives its path. */
  const write = (name: string, kv: Record<string, KvValue>, tensors: FakeTensor[]) =>
    Effect.promise(() => writeGguf(path.join(dir, name), kv, tensors)).pipe(Effect.as(path.join(dir, name)));
  return { fs, dir, at: (name: string) => path.join(dir, name), write };
});

/** The read of `path`, failed or not, as its `ModelReadError`. */
const readError = Effect.fnUntraced(function* (path: string) {
  const reader = yield* GgufReader;
  const error = yield* Effect.flip(reader.read(path));
  assert.strictEqual(error._tag, 'ModelReadError');
  return error.message;
});

const Live = GgufReader.layer.pipe(Layer.provideMerge(NodeServices.layer));

layer(Live, { excludeTestServices: true })('readModel', (it) => {
  it.effect("reads a dense model's metadata and tensors", () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const path = yield* write('dense.gguf', DENSE_KV, DENSE_TENSORS);
      const reader = yield* GgufReader;
      const m = yield* reader.read(path);
      assert.deepStrictEqual(
        {
          arch: m.arch,
          name: m.name,
          blockCount: m.blockCount,
          headCountKv: m.headCountKv,
          keyLength: m.keyLength,
          quant: m.quant,
          expertCount: m.expertCount,
          recurrent: m.recurrent,
          contextLength: m.contextLength,
          params: m.params,
        },
        {
          arch: 'llama',
          name: 'Tiny',
          blockCount: 2,
          headCountKv: [2, 2],
          keyLength: 16,
          quant: 'Q4_K_M',
          expertCount: 0,
          recurrent: false,
          contextLength: 4096,
          params: 6400 + 4096 + 8192 + 4096 + 8192 + 64 + 6400,
        },
      );
      assert.deepStrictEqual(
        Arr.map(m.tensors, (x) => [x.name, x.bytes]),
        Arr.map(DENSE_TENSORS, (x) => [x.name, x.bytes]),
      );
      assert.deepStrictEqual(m.files, [path]);
    }),
  );

  it.effect('reads a hybrid model: full_attention_interval, ssm tensors, nextn layers', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const path = yield* write(
        'hybrid.gguf',
        {
          ...DENSE_KV,
          'general.architecture': str('qwen35'),
          'qwen35.block_count': u32(2),
          'qwen35.embedding_length': u32(64),
          'qwen35.attention.head_count': u32(4),
          'qwen35.attention.head_count_kv': u32(2),
          'qwen35.attention.key_length': u32(32),
          'qwen35.attention.value_length': u32(32),
          'qwen35.full_attention_interval': u32(4),
          'qwen35.nextn_predict_layers': u32(1),
          'qwen35.ssm.inner_size': u32(8),
          'qwen35.ssm.state_size': u32(4),
          'qwen35.ssm.conv_kernel': u32(2),
        },
        [...DENSE_TENSORS, { name: 'blk.0.ssm_a', shape: [8], bytes: 32 }],
      );
      const reader = yield* GgufReader;
      const m = yield* reader.read(path);
      assert.deepStrictEqual(
        {
          fai: m.fullAttentionInterval,
          recurrent: m.recurrent,
          nextn: m.nextnLayers,
          k: m.keyLength,
          v: m.valueLength,
          ssm: m.ssmStateBytesPerSeq,
        },
        {
          fai: 4,
          recurrent: true,
          nextn: 1,
          k: 32,
          v: 32,
          ssm: (4 * 8 + (2 - 1) * 8) * 4, // layer 0 is recurrent (S, then R), layer 1 is the MTP one
        },
      );
    }),
  );

  /** The model a header of `layers` layers of architecture `arch` gives, with `kv` and `tensors` added to it. */
  const layered = Effect.fnUntraced(function* (
    arch: string,
    layers: number,
    kv: Record<string, KvValue>,
    tensors: FakeTensor[] = [],
  ) {
    const { write } = yield* workspace;
    const path = yield* write(
      `${arch}.gguf`,
      {
        'general.architecture': str(arch),
        [`${arch}.block_count`]: u32(layers),
        [`${arch}.embedding_length`]: u32(64),
        [`${arch}.attention.head_count`]: u32(4),
        [`${arch}.context_length`]: u32(4096),
        [`${arch}.vocab_size`]: u32(100),
        ...Record.mapKeys(kv, (key) => `${arch}.${key}`),
      },
      [...DENSE_TENSORS, ...tensors],
    );
    const reader = yield* GgufReader;
    return yield* reader.read(path);
  });
  const every = (period: number, layers: number) => Arr.makeBy(layers, (i) => i % period !== period - 1);

  it.effect('a sliding-window pattern written one flag per layer is read as written', () =>
    Effect.gen(function* () {
      const flags = [true, true, false, true, true, true, false, false];
      const m = yield* layered('muse-glimmer', 8, {
        'attention.sliding_window': u32(2048),
        'attention.sliding_window_pattern': { type: 'bool[]', value: flags },
      });
      assert.deepStrictEqual(m.swaLayers, flags);
      // The same flags as numbers.
      const n = yield* layered('gemma4', 4, {
        'attention.sliding_window': u32(1024),
        'attention.sliding_window_pattern': { type: 'u32[]', value: [1, 0, 1, 0] },
      });
      assert.deepStrictEqual(n.swaLayers, [true, false, true, false]);
      // A layer the array does not reach caches the whole context.
      const short = yield* layered('gemma4', 4, {
        'attention.sliding_window': u32(1024),
        'attention.sliding_window_pattern': { type: 'bool[]', value: [false, true] },
      });
      assert.deepStrictEqual(short.swaLayers, [false, true, false, false]);
    }),
  );

  it.effect('a sliding-window pattern written as a period: one full-attention layer closes each period', () =>
    Effect.gen(function* () {
      const m = yield* layered('gemma3', 6, {
        'attention.sliding_window': u32(1024),
        'attention.sliding_window_pattern': u32(3),
      });
      assert.deepStrictEqual(m.swaLayers, every(3, 6));
    }),
  );

  it.effect("without a pattern, llama.cpp's period of the architecture, 6 for one it does not know", () =>
    Effect.gen(function* () {
      const window = { 'attention.sliding_window': u32(2048) };
      assert.deepStrictEqual((yield* layered('muse-glimmer', 8, window)).swaLayers, every(4, 8));
      assert.deepStrictEqual((yield* layered('gpt-oss', 8, window)).swaLayers, every(2, 8));
      assert.deepStrictEqual((yield* layered('gemma3', 12, window)).swaLayers, every(6, 12));
      assert.deepStrictEqual((yield* layered('some-new-arch', 12, window)).swaLayers, every(6, 12));
      // The full-attention layer opens the period of these architectures.
      assert.deepStrictEqual(
        (yield* layered('smallthinker', 8, window)).swaLayers,
        Arr.makeBy(8, (i) => i % 4 !== 0),
      );
      // Every layer of these.
      for (const arch of ['deepseek4', 'deepseek41', 'dflash', 'lfm2'])
        assert.deepStrictEqual((yield* layered(arch, 4, window)).swaLayers, [true, true, true, true]);
      // These have the key and no sliding-window layer.
      for (const arch of ['phi3', 'moshi', 'glm-loop'])
        assert.deepStrictEqual((yield* layered(arch, 4, window)).swaLayers, [false, false, false, false]);
    }),
  );

  it.effect('without a sliding window, no layer is a sliding-window one', () =>
    Effect.gen(function* () {
      const m = yield* layered('muse-glimmer', 4, {});
      assert.deepStrictEqual(m.swaLayers, [false, false, false, false]);
      assert.deepStrictEqual(m.recurrentLayers, [false, false, false, false]);
      assert.strictEqual(m.indexerWidth, 0);
    }),
  );

  it.effect('the layers that share the KV cache of an earlier one, whatever the architecture', () =>
    Effect.gen(function* () {
      const from = (first: number, layers: number) => Arr.makeBy(layers, (i) => i >= first);
      const last = yield* layered('some-new-arch', 8, { 'attention.shared_kv_layers': u32(3) });
      assert.deepStrictEqual(last.sharedKvLayers, from(5, 8));
      const mapped = yield* layered('some-new-arch', 4, {
        'attention.kv_source_map': { type: 'u32[]', value: [0, 1, 1, 3] },
      });
      assert.deepStrictEqual(mapped.sharedKvLayers, [false, false, true, false]);
      assert.deepStrictEqual((yield* layered('qwen3', 4, {})).sharedKvLayers, from(4, 4));
    }),
  );

  it.effect('the key and value lengths of the sliding-window layers: their own, else those of the others', () =>
    Effect.gen(function* () {
      const lengths = { 'attention.key_length': u32(512), 'attention.value_length': u32(384) };
      const same = yield* layered('some-new-arch', 4, lengths);
      assert.deepStrictEqual([same.keyLengthSwa, same.valueLengthSwa], [512, 384]);
      const own = yield* layered('some-new-arch', 4, {
        ...lengths,
        'attention.key_length_swa': u32(256),
        'attention.value_length_swa': u32(128),
      });
      assert.deepStrictEqual([own.keyLength, own.valueLength], [512, 384]);
      assert.deepStrictEqual([own.keyLengthSwa, own.valueLengthSwa], [256, 128]);
    }),
  );

  it.effect(
    'the recurrent layers: as the header lists them, else by the interval, else those with a recurrent tensor',
    () =>
      Effect.gen(function* () {
        const ssm = (index: number): FakeTensor => ({ name: `blk.${index}.ssm_a.weight`, shape: [8], bytes: 32 });
        const listed = yield* layered(
          'qwen4exp',
          4,
          {
            'attention.recurrent_layers': { type: 'bool[]', value: [true, false, true, true] },
            full_attention_interval: u32(2),
          },
          [ssm(0)],
        );
        assert.deepStrictEqual(listed.recurrentLayers, [true, false, true, true]);
        const interval = yield* layered('qwen35', 8, { full_attention_interval: u32(4) }, [ssm(0)]);
        assert.deepStrictEqual(interval.recurrentLayers, every(4, 8));
        // nemochonk: attention where it has KV heads, which is where it has no recurrent tensor.
        const byTensors = yield* layered(
          'nemochonk',
          5,
          { 'attention.head_count_kv': { type: 'u32[]', value: [0, 0, 1, 0, 1] } },
          [ssm(0), ssm(1), ssm(3)],
        );
        assert.deepStrictEqual(byTensors.recurrentLayers, [true, true, false, true, false]);
        // An MTP layer is not a recurrent one.
        const mtp = yield* layered('qwen35', 4, { full_attention_interval: u32(4), nextn_predict_layers: u32(1) }, [
          ssm(0),
        ]);
        assert.deepStrictEqual(mtp.recurrentLayers, [true, true, true, false]);
      }),
  );

  it.effect('the recurrent state per sequence: S and R of each recurrent layer, as llama.cpp sizes them', () =>
    Effect.gen(function* () {
      const ssm: FakeTensor = { name: 'blk.0.ssm_a.weight', shape: [8], bytes: 32 };
      // Qwen4 35B: 128 x 4096 of state and 3 x (4096 + 2 x 16 x 128) of convolution history on each of 30 layers.
      const qwen4 = yield* layered(
        'qwen4exp',
        41,
        {
          full_attention_interval: u32(4),
          nextn_predict_layers: u32(1),
          'ssm.inner_size': u32(4096),
          'ssm.state_size': u32(128),
          'ssm.conv_kernel': u32(4),
          'ssm.group_count': u32(16),
        },
        [ssm],
      );
      assert.strictEqual(qwen4.ssmStateBytesPerSeq, 30 * (524288 + 24576) * 4);
      // NemoChonk Nano: 128 x 128 x 24 of state and 3 x (3072 + 3 x (3072 + 1536)) of history on each of 32 layers.
      const attention = new Set([3, 7, 12, 17, 22, 27, 32, 36]);
      const nemochonk = yield* layered(
        'nemochonk',
        40,
        {
          'ssm.inner_size': u32(1536),
          'ssm.state_size': u32(128),
          'ssm.conv_kernel': u32(4),
          'ssm.group_count': u32(24),
        },
        Arr.flatMap(
          Arr.makeBy(40, (i) => i),
          (i) => (attention.has(i) ? [] : [{ name: `blk.${i}.ssm_a.weight`, shape: [8], bytes: 32 }]),
        ),
      );
      assert.strictEqual(nemochonk.ssmStateBytesPerSeq, 32 * (393216 + 50688) * 4);
    }),
  );

  it.effect(
    'what the compute buffers are sized by: the feed-forward width, the streams, the pooling of the indexer',
    () =>
      Effect.gen(function* () {
        const tensor = (name: string, shape: number[]): FakeTensor => ({ name, shape, bytes: 32 });
        const dense = yield* layered('muse-glimmer', 2, {}, [
          tensor('blk.0.ffn_down.weight', [8, 4]),
          tensor('blk.1.ffn_down.weight', [16, 4]),
        ]);
        // The gate, the up projection and their product, on the widest layer.
        assert.strictEqual(dense.feedForwardFloats, 3 * 16);
        assert.strictEqual(dense.streams, 1);
        assert.strictEqual(dense.indexerPool, 0);
        // 8 experts, each with 4 + 4 + 16 elements.
        const moe = yield* layered(
          'qwen4exp',
          2,
          {
            expert_count: u32(256),
            expert_used_count: u32(8),
            'hyper_connection.count': u32(4),
            'attention.indexer.key_length': u32(128),
            'attention.compress_ratios': { type: 'u32[]', value: [0, 4] },
          },
          [
            tensor('blk.0.ffn_gate_exps.weight', [16, 4, 2]),
            tensor('blk.0.ffn_up_exps.weight', [16, 4, 2]),
            tensor('blk.0.ffn_down_exps.weight', [4, 16, 2]),
          ],
        );
        assert.strictEqual(moe.feedForwardFloats, 8 * (4 + 4 + 16));
        assert.strictEqual(moe.streams, 4);
        assert.strictEqual(moe.indexerPool, 4);
        const raw = yield* layered('nemochonk', 2, { 'attention.indexer.key_length': u32(128) });
        assert.strictEqual(raw.indexerPool, 1);
        // Without a feed-forward tensor to read: four times the embedding, the usual width.
        assert.strictEqual(raw.feedForwardFloats, 3 * 4 * 64);
      }),
  );

  it.effect("the indexer's key cache: its keys, with their pooled copy when qwen4exp compresses", () =>
    Effect.gen(function* () {
      const key = { 'attention.indexer.key_length': u32(128) };
      const pooled = yield* layered('qwen4exp', 4, {
        ...key,
        'attention.compress_ratios': { type: 'u32[]', value: [0, 0, 0, 4] },
      });
      assert.strictEqual(pooled.indexerWidth, 256);
      assert.strictEqual((yield* layered('qwen4exp', 4, key)).indexerWidth, 128);
      assert.strictEqual((yield* layered('nemochonk', 4, key)).indexerWidth, 128);
      // Not sized for an architecture whose indexer cache was not measured.
      assert.strictEqual((yield* layered('deepseek4', 4, key)).indexerWidth, 0);
    }),
  );

  it.effect('the compressed keys of DeepSeek-V4, by the ratio of each layer (#264)', () =>
    Effect.gen(function* () {
      const keys = {
        'attention.key_length': u32(512),
        'attention.head_count_kv': u32(1),
        'attention.indexer.key_length': u32(128),
      };
      const v4 = yield* layered('deepseek4', 3, {
        ...keys,
        'attention.compress_ratios': { type: 'u32[]', value: [0, 4, 128] },
      });
      assert.deepStrictEqual(v4.blockKeys, [
        null,
        { ratio: 4, width: 640, state: 2 * 8 * 2 * 640 },
        { ratio: 128, width: 512, state: 2 * 128 * 512 },
      ]);
      // V4.1: only the layers the others read.
      const v41 = yield* layered('deepseek41', 3, {
        ...keys,
        'attention.compress_ratios': { type: 'u32[]', value: [0, 2, 2] },
        'attention.kv_source_layers': { type: 'u32[]', value: [1] },
      });
      assert.deepStrictEqual(v41.blockKeys, [null, { ratio: 2, width: 640, state: 2 * 2 * 512 }, null]);
      assert.isNull((yield* layered('qwen3', 3, keys)).blockKeys);
    }),
  );

  it.effect('sums the shards of a -00001-of-00002 model', () =>
    Effect.gen(function* () {
      const { fs, write } = yield* workspace;
      const p1 = yield* write('big-00001-of-00002.gguf', DENSE_KV, Arr.take(DENSE_TENSORS, 3));
      const p2 = yield* write(
        'big-00002-of-00002.gguf',
        { 'general.architecture': str('llama') },
        Arr.drop(DENSE_TENSORS, 3),
      );
      const reader = yield* GgufReader;
      const m = yield* reader.read(p1);
      assert.deepStrictEqual(m.files, [p1, p2]);
      const [s1, s2] = yield* Effect.forEach([p1, p2], (p) => fs.stat(p));
      assert.strictEqual(m.fileBytes, Number(s1!.size) + Number(s2!.size));
      assert.deepStrictEqual(
        Arr.map(m.tensors, (x) => x.name),
        Arr.map(DENSE_TENSORS, (x) => x.name),
      );
      assert.strictEqual(m.blockCount, 2);
    }),
  );

  it.effect('a missing shard is a ModelReadError', () =>
    Effect.gen(function* () {
      const { write, at } = yield* workspace;
      const p1 = yield* write('lone-00001-of-00002.gguf', DENSE_KV, DENSE_TENSORS);
      const message = yield* readError(p1);
      assert.strictEqual(message, `file not found: ${at('lone-00002-of-00002.gguf')}`);
    }),
  );

  it.effect('an absent file is a ModelReadError', () =>
    Effect.gen(function* () {
      const { at } = yield* workspace;
      const message = yield* readError(at('nope.gguf'));
      assert.strictEqual(message, `file not found: ${at('nope.gguf')}`);
    }),
  );

  it.effect('a file that is not a GGUF is a ModelReadError', () =>
    Effect.gen(function* () {
      const { fs, at } = yield* workspace;
      yield* fs.writeFileString(at('junk.gguf'), 'hello');
      const message = yield* readError(at('junk.gguf'));
      assert.match(message, /^unreadable GGUF: ./);
    }),
  );

  it.effect('a path through a regular file is file not found (ENOTDIR)', () =>
    Effect.gen(function* () {
      const { write, at } = yield* workspace;
      const file = yield* write('plain.gguf', DENSE_KV, DENSE_TENSORS);
      const message = yield* readError(`${file}/inner.gguf`);
      assert.strictEqual(message, `file not found: ${at('plain.gguf')}/inner.gguf`);
    }),
  );

  it.effect('the cache returns the same object until the file changes', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const path = yield* write('cached.gguf', DENSE_KV, DENSE_TENSORS);
      const reader = yield* GgufReader;
      const a = yield* reader.read(path);
      const again = yield* reader.read(path);
      assert.strictEqual(again, a);
      yield* Effect.sleep('20 millis');
      yield* write('cached.gguf', DENSE_KV, Arr.take(DENSE_TENSORS, 5));
      const changed = yield* reader.read(path);
      assert.notStrictEqual(changed, a);
    }),
  );

  it.effect('a changed second shard is re-read even when the first is untouched', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const p1 = yield* write('two-00001-of-00002.gguf', DENSE_KV, Arr.take(DENSE_TENSORS, 3));
      const arch = { 'general.architecture': str('llama') };
      yield* write('two-00002-of-00002.gguf', arch, Arr.drop(DENSE_TENSORS, 3));
      const reader = yield* GgufReader;
      const a = yield* reader.read(p1);
      yield* Effect.sleep('20 millis');
      yield* write('two-00002-of-00002.gguf', arch, Arr.take(Arr.drop(DENSE_TENSORS, 3), 2));
      const b = yield* reader.read(p1);
      assert.notStrictEqual(b, a);
      assert.strictEqual(b.tensors.length, 5);
    }),
  );

  it.effect('the cache keeps the last 8 models only', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const reader = yield* GgufReader;
      const first = yield* write('many-0.gguf', DENSE_KV, DENSE_TENSORS);
      const a = yield* reader.read(first);
      for (let i = 1; i <= 8; i++) {
        const p = yield* write(`many-${i}.gguf`, DENSE_KV, DENSE_TENSORS);
        yield* reader.read(p);
      }
      const again = yield* reader.read(first);
      assert.notStrictEqual(again, a);
    }),
  );

  it.effect('a failed read is not cached: the file fixed, the next read succeeds', () =>
    Effect.gen(function* () {
      const { fs, write, at } = yield* workspace;
      const source = yield* write('good.gguf', DENSE_KV, DENSE_TENSORS);
      const good = yield* fs.readFile(source);
      // The same size and the same mtime before and after the fix: the stamp does not change, only the content.
      const path = at('fixed.gguf');
      const when = 1_700_000_000; // seconds
      yield* fs.writeFile(path, new Uint8Array(good.length));
      yield* fs.utimes(path, when, when);
      const reader = yield* GgufReader;
      const before = yield* reader.stamp(path);
      const message = yield* readError(path);
      assert.match(message, /^unreadable GGUF: /);
      yield* fs.writeFile(path, good);
      yield* fs.utimes(path, when, when);
      const after = yield* reader.stamp(path);
      assert.strictEqual(after, before);
      const m = yield* reader.read(path);
      assert.strictEqual(m.name, 'Tiny');
    }),
  );

  it.effect.skipIf(process.getuid?.() === 0)(
    'a file behind a directory the user cannot enter is told apart from a missing one',
    () =>
      Effect.gen(function* () {
        const { fs, write, at } = yield* workspace;
        yield* fs.makeDirectory(at('locked'));
        const path = yield* write('locked/m.gguf', DENSE_KV, DENSE_TENSORS);
        yield* fs.chmod(at('locked'), 0o000);
        const message = yield* readError(path).pipe(Effect.ensuring(Effect.orDie(fs.chmod(at('locked'), 0o755))));
        assert.strictEqual(message, `permission denied: ${path}`);
      }),
  );

  it.effect('a multimodal projector is kind mmproj; a chat template is noticed', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const reader = yield* GgufReader;
      const mm = yield* write('mm.gguf', { 'general.architecture': str('clip'), 'general.type': str('mmproj') }, [
        { name: 'v.patch_embd.weight', shape: [4], bytes: 64 },
      ]);
      assert.strictEqual((yield* reader.read(mm)).kind, 'mmproj');
      const chat = yield* write(
        'chat.gguf',
        { ...DENSE_KV, 'tokenizer.chat_template': str('{{ messages }}') },
        DENSE_TENSORS,
      );
      const m = yield* reader.read(chat);
      assert.deepStrictEqual([m.kind, m.hasChatTemplate], ['model', true]);
      const dense = yield* write('dense.gguf', DENSE_KV, DENSE_TENSORS);
      assert.strictEqual((yield* reader.read(dense)).hasChatTemplate, false);
    }),
  );

  it.effect('refuses a header whose block count is implausible: an array of that length could exhaust the memory', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const path = yield* write('huge.gguf', { ...DENSE_KV, 'llama.block_count': u32(100_000) }, DENSE_TENSORS);
      const message = yield* readError(path);
      assert.strictEqual(message, 'unreadable GGUF: implausible block count 100000');
    }),
  );

  it.effect('refuses a file cut short: before its last tensor, or in its header', () =>
    Effect.gen(function* () {
      const { fs, write } = yield* workspace;
      const path = yield* write('cut.gguf', DENSE_KV, DENSE_TENSORS);
      const { size } = yield* fs.stat(path);
      yield* fs.truncate(path, Number(size) - 6400 - 64);
      const tensors = yield* readError(path);
      assert.match(tensors, /^unreadable GGUF: truncated file \(.+, and its last tensor starts at .+\)$/);
      // The names of the last tensors are gone.
      yield* fs.truncate(path, 700);
      const header = yield* readError(path);
      assert.match(header, /^unreadable GGUF: /);
    }),
  );

  it.effect('reads the heads given per layer: the most of them, and the size of the first layer’s', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const heads: Record<string, KvValue> = {
        ...DENSE_KV,
        'llama.attention.head_count': { type: 'u32[]', value: [4, 8] },
      };
      const reader = yield* GgufReader;
      const listed = yield* write('heads.gguf', heads, DENSE_TENSORS);
      const both = yield* reader.read(listed);
      assert.deepStrictEqual(
        [both.headCount, both.headCounts, both.headCountKv, both.keyLength],
        [8, [4, 8], [2, 2], 16],
      );
      // Without KV heads, those of each layer.
      const without = Record.remove(heads, 'llama.attention.head_count_kv');
      const bare = yield* write('alone.gguf', without, DENSE_TENSORS);
      const alone = yield* reader.read(bare);
      assert.deepStrictEqual(alone.headCountKv, [4, 8]);
    }),
  );

  it.effect('the feed-forward width comes from the header when no tensor tells it', () =>
    Effect.gen(function* () {
      const { write } = yield* workspace;
      const reader = yield* GgufReader;
      const path = yield* write('ffn.gguf', { ...DENSE_KV, 'llama.feed_forward_length': u32(100) }, DENSE_TENSORS);
      const model = yield* reader.read(path);
      assert.strictEqual(model.feedForwardFloats, 3 * 100);
    }),
  );

  it.effect('the stamp is the mtime in ms and the size of every part', () =>
    Effect.gen(function* () {
      const { fs, write } = yield* workspace;
      const p1 = yield* write('st-00001-of-00002.gguf', DENSE_KV, Arr.take(DENSE_TENSORS, 3));
      const p2 = yield* write(
        'st-00002-of-00002.gguf',
        { 'general.architecture': str('llama') },
        Arr.drop(DENSE_TENSORS, 3),
      );
      // In seconds, with fractions a double holds exactly (.125, .5).
      yield* fs.utimes(p1, 1_700_000_000.125, 1_700_000_000.125);
      yield* fs.utimes(p2, 1_700_000_000.5, 1_700_000_000.5);
      const [s1, s2] = yield* Effect.forEach([p1, p2], (p) => fs.stat(p));
      const reader = yield* GgufReader;
      const stamp = yield* reader.stamp(p1);
      assert.strictEqual(stamp, `1700000000125:${Number(s1!.size)}|1700000000500:${Number(s2!.size)}`);
    }),
  );
});

describe('vocabulary size', () => {
  const shard = (metadata: Record<string, unknown>, outputShape: number[] = [64, 7]): ParsedShard => ({
    metadata: { 'general.architecture': 'qwen35', ...metadata },
    tensorInfos: [{ name: 'output.weight', shape: Arr.map(outputShape, BigInt), dtype: 0, offset: 0n }],
    tensorDataOffset: 0n,
  });
  const vocab = (s: ParsedShard) =>
    parseModel({ path: '/m.gguf', shards: [s], fileSizes: [100], parameterCount: 0 }).vocabSize;

  it('<arch>.vocab_size when present', () =>
    assert.strictEqual(vocab(shard({ 'qwen35.vocab_size': 9, 'tokenizer.ggml.tokens': ['a', 'b'] })), 9));
  it("else the tokenizer's token list (llama.cpp's own source)", () =>
    assert.strictEqual(vocab(shard({ 'tokenizer.ggml.tokens': ['a', 'b', 'c', 'd', 'e'] })), 5));
  it("else the output tensor's second dimension", () => assert.strictEqual(vocab(shard({})), 7));
  it("else the embedding tensor's", () => {
    const s: ParsedShard = {
      ...shard({}),
      tensorInfos: [{ name: 'token_embd.weight', shape: [64n, 11n], dtype: 0, offset: 0n }],
    };
    assert.strictEqual(vocab(s), 11);
  });
});
