import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { cacheOf, dryRunArgs, dryRunReader } from './dryRun.ts';
import { catalogFrom, parseHelp } from './flags.ts';

const fixture = (path: string) => readFile(join(import.meta.dirname, '../../../../testdata', path), 'utf8');

const catalog = parseHelp(await fixture('llama-fit-params-help.txt'));
/** Qwen4-35B-A3B on three cards, layers 0, 1, 3, 39 and 40 (its MTP head) kept, then the start of the second graph. */
const LOG = (await fixture('llama-fit-params-dry-run.txt')).split('\n');

const LOGGING = ['--offline', '--no-log-jsonl', '--no-log-prefix', '--no-log-timestamps', '-lv', '5'];

describe('dryRunArgs', () => {
  test('keeps what llama-fit-params knows, each flag with its values, and drops the flags of the server', () => {
    const args =
      '-m /m/a.gguf -md /m/draft.gguf -c 32768 --host 127.0.0.1 --port 8081 -ngl -1 --metrics --spec-type draft-dflash -ot blk\\.1\\.=CPU -fa on';
    expect(dryRunArgs(catalog, args.split(' '))).toStrictEqual(
      `-m /m/a.gguf -c 32768 -ngl -1 -ot blk\\.1\\.=CPU -fa on ${LOGGING.join(' ')}`.split(' '),
    );
  });

  test("its own verbosity replaces the server's, and nothing is written to the server's log file", () => {
    const args = ['-lv', '3', '-m', 'a.gguf', '--log-file', '/tmp/server.log', '--log-jsonl', '--ctx-size=4096', '-v'];
    expect(dryRunArgs(catalog, args)).toStrictEqual(['-m', 'a.gguf', '--ctx-size=4096', ...LOGGING]);
    // llama.cpp reads underscores as dashes.
    const underscored = ['-m', 'a.gguf', '--log_file', '/tmp/server.log', '--log_disable', '--ctx_size=4096'];
    expect(dryRunArgs(catalog, underscored)).toStrictEqual(['-m', 'a.gguf', '--ctx_size=4096', ...LOGGING]);
  });
});

test('dryRunArgs passes its own flags only to a build that has them', () => {
  const flags = catalog.flags.filter((f) => !f.names.includes('--log-jsonl') && !f.names.includes('--offline'));
  expect(dryRunArgs(catalogFrom(flags), ['-m', 'a.gguf', '--log-jsonl'])).toStrictEqual([
    '-m',
    'a.gguf',
    '--no-log-prefix',
    '--no-log-timestamps',
    '-lv',
    '5',
  ]);
});

describe('dryRunReader', () => {
  const read = (lines: readonly string[]) => {
    const reader = dryRunReader();
    const end = lines.findIndex((line) => reader.line(line));
    return { end, result: reader.result() };
  };

  test('stops at the end of the first graph', () => {
    const { end } = read(LOG);
    const graphs = LOG.flatMap((line, i) => (line.startsWith('## SPLIT #0') ? [i] : []));
    expect(end).toBe(graphs[1]);
  });

  test('reads the tensors in the order they are created, and those the model leaves out', () => {
    const { result } = read(LOG);
    expect(result?.tensors.slice(0, 2)).toStrictEqual(['token_embd.weight', 'output_hc_norm.weight']);
    expect(result?.tensors).toContain('blk.3.attn_q.weight');
    expect(result?.unused).toHaveLength(30);
    expect(result?.unused.every((name) => name.startsWith('blk.40.'))).toBe(true);
  });

  test('reads the cache of each layer: keys and values, or a recurrent state', () => {
    expect(read(LOG).result?.caches).toStrictEqual([
      { layer: 3, kind: 'kv' },
      { layer: 39, kind: 'kv' },
      { layer: 0, kind: 'state' },
      { layer: 1, kind: 'state' },
    ]);
  });

  test('reads what the graph uses in its order, from the embeddings to the output', () => {
    const uses = read(LOG).result?.uses ?? [];
    expect(uses.slice(0, 3)).toStrictEqual(['per_layer_token_embd', 'token_embd.weight', 'blk.0.hc_attn_norm.w']);
    expect(uses.at(-1)).toBe('output.weight');
    expect(uses).toContain('cache_k_l3');
    expect(uses.indexOf('blk.0.ffn_down_exps.')).toBeLessThan(uses.indexOf('blk.3.hc_attn_norm.w'));
    expect(uses.some((name, i) => name === uses[i - 1])).toBe(false);
  });

  test('gives nothing for a graph cut short', () => {
    const first = LOG.findIndex((line) => /^node #.*blk\.0\./.test(line));
    expect(first).toBeGreaterThan(0);
    expect(read(LOG.slice(0, first + 1))).toStrictEqual({ end: -1, result: null });
  });

  test('gives nothing for the log of a program that built no graph', () => {
    expect(read(['error: invalid argument: -md']).result).toBeNull();
    expect(read(LOG.slice(0, 60)).result).toBeNull();
  });
});

test('cacheOf tells the KV cache from the state of a recurrent layer', () => {
  expect(cacheOf('cache_k_l3')).toStrictEqual({ layer: 3, kind: 'kv' });
  expect(cacheOf('cache_v_l12')).toStrictEqual({ layer: 12, kind: 'kv' });
  expect(cacheOf('cache_r_l0')).toStrictEqual({ layer: 0, kind: 'state' });
  expect(cacheOf('cache_ple_r_l1')).toStrictEqual({ layer: 1, kind: 'state' });
  expect(cacheOf('blk.0.attn_q.weight')).toBeNull();
});
