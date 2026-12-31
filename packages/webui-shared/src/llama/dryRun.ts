/**
 * What `llama-fit-params` tells of a model without loading it. It opens the header, places every tensor and builds the
 * graph of a micro-batch with buffers of no size: at `-lv 5` with `GGML_SCHED_DEBUG=2`, it logs the tensors in the order
 * they are created (their order in a buffer), those the model does not use, the layers that hold a cache, and the graph
 * node by node. Where the layers go is not read: it depends on the memory that was free then.
 */
import { type FlagCatalog, flagOf, isFlag } from './flags.ts';

/** What makes a program log the graph (`ggml-backend.cpp`): 2 adds the nodes to the splits. */
export const DRY_RUN_ENV = { GGML_SCHED_DEBUG: '2' } as const;

/** The log a dry run is read from: every message, as the reader expects its lines. */
const LOG_ARGS = ['--no-log-prefix', '--no-log-timestamps', '-lv', '5'];

/** Flags of a server's command line that would print something else, or write to the server's own log file. */
const NOT_KEPT = new Set([
  '-h',
  '--help',
  '--usage',
  '--version',
  '-cl',
  '--cache-list',
  '--completion-bash',
  '-fitp',
  '--fit-print',
  '--log-file',
  '--log-disable',
  '--log-colors',
  '--log-jsonl',
  '--no-log-jsonl',
  '--log-prefix',
  '--no-log-prefix',
  '--log-timestamps',
  '--no-log-timestamps',
  '-v',
  '--verbose',
  '--log-verbose',
  '-lv',
  '--verbosity',
  '--log-verbosity',
  '--offline',
]);

/** llama.cpp takes `--log_file` for `--log-file`. */
const dashed = (flag: string) => (flag.startsWith('--') ? flag.replaceAll('_', '-') : flag);

/**
 * The arguments of the dry run of a server started with `args`: those `catalog` (the `--help` of `llama-fit-params`)
 * knows, each with its values. It refuses to start on a flag of the server alone (`--port`, `-md`, `--spec-type`…).
 * `--offline`: a dry run downloads nothing. `--no-log-jsonl`: a log in JSON, which `LLAMA_ARG_LOG_JSONL` turns on too,
 * goes to stdout.
 */
export function dryRunArgs(catalog: FlagCatalog, args: readonly string[]): string[] {
  const kept: string[] = [];
  let keeping = true;
  for (const arg of args) {
    if (isFlag(arg)) keeping = flagOf(catalog, arg) !== undefined && !NOT_KEPT.has(dashed(arg.split('=')[0]!));
    if (keeping) kept.push(arg);
  }
  const own = ['--offline', '--no-log-jsonl'].filter((flag) => catalog.byName.has(flag));
  return [...kept, ...own, ...LOG_ARGS];
}

/** The memory a layer keeps between tokens: its keys and values, or the state of a recurrent layer. */
export type CacheKind = 'kv' | 'state';

/** What a dry run told. */
export interface DryRun {
  /** Every tensor llama.cpp looks for, in the order it creates them; some are not in the file (optional ones). */
  tensors: string[];
  /** Tensors of the file it leaves out (an MTP head without its speculative type). */
  unused: string[];
  /** The layers that hold a cache, each kind once per layer. */
  caches: { layer: number; kind: CacheKind }[];
  /**
   * The weights and caches the graph reads, in the order it does, without immediate repeats. A weight's name is cut to
   * its first 20 characters, as the log prints it.
   */
  uses: string[];
}

/** Characters of a tensor's name in the log of the graph (`%20.20s`). */
export const GRAPH_NAME_LENGTH = 20;

const CREATED = /^create_tensor: loading tensor (\S+)$/;
const UNUSED = /^model has unused tensor (\S+) /;
const KV_LAYER = /^llama_kv_cache: layer\s+(\d+): dev = /;
const STATE_LAYER = /^llama_memory_recurrent, layer\s+(\d+): dev = /;
const FIRST_SPLIT = '## SPLIT #0:';
const NODE = /^node #\s*\d+ .*? use=\d+,c=\d+:(.*)$/;
/** A weight or a cache among the sources of a node; an input or an intermediate result has another name. */
const SOURCE = /(?<![\w.#-])(?:blk\.\d+\.[\w.]*|cache_\w+_l\d+|(?:per_layer_)?token_embd[\w.]*|output[\w.]*)/g;
const CACHE = /^cache_(\w+)_l(\d+)$/;

/** The cache a graph source is, null for a weight: `cache_k_l3` and `cache_v_l3` are the KV cache of layer 3. */
export function cacheOf(source: string): { layer: number; kind: CacheKind } | null {
  const m = CACHE.exec(source);
  if (m === null) return null;
  const kv = /^(?:\w*_)?(?:k|v)(?:_rot)?$/.test(m[1]!);
  return { layer: Number(m[2]), kind: kv ? 'kv' : 'state' };
}

export interface DryRunReader {
  /** Reads the next line of the log; true once the first graph is whole: the rest repeats it. */
  line: (text: string) => boolean;
  /** What was read, null before the end of a graph (another program, a model it cannot open, a run cut short). */
  result: () => DryRun | null;
}

/** Reads the log of a dry run line by line, up to the end of its first graph. */
export function dryRunReader(): DryRunReader {
  const tensors = new Set<string>();
  const unused = new Set<string>();
  const caches = new Map<string, { layer: number; kind: CacheKind }>();
  const uses: string[] = [];
  let graph = false;
  let done = false;
  const cache = (layer: string, kind: CacheKind) => caches.set(`${kind} ${layer}`, { layer: Number(layer), kind });
  const line = (text: string): boolean => {
    if (done) return true;
    if (graph) {
      const node = NODE.exec(text);
      if (node !== null) {
        for (const [name] of node[1]!.matchAll(SOURCE)) if (uses.at(-1) !== name) uses.push(name);
      } else if (text.startsWith(FIRST_SPLIT) || !/^(?:## SPLIT|node #|\s*$)/.test(text)) done = uses.length > 0;
      return done;
    }
    const created = CREATED.exec(text);
    if (created !== null) tensors.add(created[1]!);
    else if (text.startsWith(FIRST_SPLIT)) graph = true;
    else {
      const left = UNUSED.exec(text);
      if (left !== null) unused.add(left[1]!);
      const kv = KV_LAYER.exec(text);
      if (kv !== null) cache(kv[1]!, 'kv');
      const state = STATE_LAYER.exec(text);
      if (state !== null) cache(state[1]!, 'state');
    }
    return false;
  };
  return {
    line,
    result: () =>
      done && tensors.size > 0
        ? { tensors: [...tensors], unused: [...unused], caches: [...caches.values()], uses }
        : null,
  };
}
