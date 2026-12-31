/**
 * Compares what llama-webui copies by hand from llama.cpp's source with a checkout of it: the tables that size the
 * memory of an architecture, the names and block sizes of the quantizations, a few constants. No `--help` tells them,
 * so nothing else sees them go out of date. `.github/workflows/llama-tables.yml` runs it every week.
 *
 *   git clone --depth 1 https://github.com/ggml-org/llama.cpp
 *   node scripts/ci/llama-tables.ts --llama llama.cpp [--summary "$GITHUB_STEP_SUMMARY"]
 *
 * Exits 1 on a difference, or when llama.cpp's source is no longer written the way `llama-source.ts` reads it.
 * Not compared: the rules of `-sm tensor` (`app/server/memory/tensorSplit.ts`), code rather than a table, and what
 * the code of a cache allocates (`BLOCK_KEY_ARCHS`, `INDEXER_ROWS`): only which architecture creates which cache.
 */
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DENSE_FFN } from '../../app/server/memory/layout.ts';
import { blockSize, fileTypeName, tensorTypeName } from '../../app/server/models/ggml.ts';
import { BLOCK_KEY_ARCHS, HOUSEHOLDERS, INDEXER_ROWS, SWA_PERIODS } from '../../app/server/models/gguf.ts';
import { LAZY_ARCHS, LAZY_MIN_BYTES, PIPELINE_COPIES, SERVER_SLOTS } from '../../app/server/tuning/memory.ts';
import { draftTypeOf } from '../../packages/webui-shared/src/llama/drafts.ts';
import { EXPERT_TENSORS } from '../../packages/webui-shared/src/llama/tensors.ts';
import {
  type Arch,
  archsOf,
  type Checkout,
  draftPrefixesOf,
  fileTypesOf,
  periodText,
  tensorNamesOf,
  tensorTypesOf,
  textIn,
  UnreadableSource,
} from './llama-source.ts';

/** What llama-webui says of the architectures. */
export interface ArchTables {
  /** The sliding-window layers of an architecture whose header does not list them. */
  readonly windows: Readonly<Record<string, string>>;
  /** Those llama.cpp finds in a way no period says: how, once someone has read it. It is compared instead of `windows`. */
  readonly readWindows: Readonly<Record<string, string>>;
  readonly householders: Readonly<Record<string, number>>;
  readonly lazy: ReadonlySet<string>;
  /** The caches of its own an architecture creates, counted or not. */
  readonly caches: Readonly<Record<string, string>>;
}

const cachesOf = (archs: ReadonlyArray<string>, cache: string): Record<string, string> =>
  Object.fromEntries(archs.map((arch) => [arch, cache] as const));

/**
 * The caches the estimate does not count in full: the keys of their indexer are left out (`INDEXER_ROWS` is for the
 * architectures whose loads were measured). An architecture that appears here has been looked at, no more.
 */
export const UNCOUNTED_CACHES: Readonly<Record<string, string>> = {
  deepseek32: 'llama_kv_cache_dsa',
  dots3note: 'llama_kv_cache_dsa_iswa',
  'glm-dsa': 'llama_kv_cache_dsa_iswa, llama_kv_cache_dsa',
  'glm-loop': 'llama_kv_cache_dsa_iswa, llama_kv_cache_dsa',
  'glm5-next': 'llama_memory_hybrid_idx',
  hy_v4: 'llama_kv_cache_dsa',
  hy_v4_flash: 'llama_kv_cache_dsa_iswa',
  'kimi-k31': 'llama_memory_hybrid_idx',
  'minimax-m3': 'llama_kv_cache_msa',
  'mistral-large4': 'llama_kv_cache_dsa',
};

const TABLES: ArchTables = {
  windows: Object.fromEntries(Object.entries(SWA_PERIODS).map(([arch, period]) => [arch, periodText(period)])),
  readWindows: {
    // One class for both. glm-dsa has no window; glm-loop adds a windowed cache for each layer it runs twice
    'glm-dsa': 'its own code',
    'glm-loop': 'its own code',
    // Every attention layer (`SWA_PERIODS`: 0)
    lfm2: 'its own code',
    // It copies the flags of the layers it runs again, and has no window
    nanbeige: 'its own code',
  },
  householders: HOUSEHOLDERS,
  lazy: LAZY_ARCHS,
  caches: {
    ...UNCOUNTED_CACHES,
    ...cachesOf(BLOCK_KEY_ARCHS, 'llama_kv_cache_dsv4'),
    ...cachesOf(Object.keys(INDEXER_ROWS), 'llama_memory_hybrid_idx'),
  },
};

const differs = (options: { what: string; theirs: string | null; ours: string | null }): string[] =>
  options.theirs === options.ours
    ? []
    : [`${options.what}: llama.cpp has ${options.theirs ?? 'none'}, llama-webui ${options.ours ?? 'none'}`];

/** The differences between the architectures of llama.cpp and the tables of llama-webui. */
export function archGaps(archs: ReadonlyArray<Arch>, tables: ArchTables): string[] {
  const names = new Set(archs.map(({ name }) => name));
  const listed = new Set(
    [tables.windows, tables.readWindows, tables.householders, tables.caches]
      .flatMap(Object.keys)
      .concat(...tables.lazy),
  );
  const gaps: string[] = [];
  for (const { name, window, householders, lazy, caches } of archs) {
    const compare = (fact: string, theirs: string | null, ours: string | null) =>
      gaps.push(...differs({ what: `\`${name}\`, ${fact}`, theirs, ours }));
    compare(
      'full-attention layers beside the sliding window',
      window,
      tables.readWindows[name] ?? tables.windows[name] ?? null,
    );
    compare('Householder reflections', householders?.toString() ?? null, tables.householders[name]?.toString() ?? null);
    compare('table read on demand', lazy ? 'one' : null, tables.lazy.has(name) ? 'one' : null);
    compare('cache of its own', caches.join(', ') || null, tables.caches[name] ?? null);
  }
  for (const name of listed) if (!names.has(name)) gaps.push(`\`${name}\`: llama.cpp no longer loads it`);
  return gaps;
}

function typeGaps(source: Checkout): string[] {
  const gaps: string[] = [];
  for (const [value, { name, block }] of tensorTypesOf(source))
    gaps.push(
      ...differs({ what: `tensor type ${value}`, theirs: name, ours: tensorTypeName(value) ?? null }),
      ...differs({ what: `elements in a block of \`${name}\``, theirs: String(block), ours: String(blockSize(value)) }),
    );
  for (const [value, name] of fileTypesOf(source))
    gaps.push(...differs({ what: `file type ${value}`, theirs: name, ours: fileTypeName(value) ?? null }));
  return gaps;
}

/** The product of a C expression of integers: `4ull * 1024 * 1024`. */
const product = (text: string): string =>
  String(text.split('*').reduce((total, factor) => total * Number.parseInt(factor.trim(), 10), 1));

/** The tensors the expression of `--n-cpu-moe` or `--n-cpu-ffn` takes and ours does not, or the reverse. */
function patternGaps(source: Checkout, options: { name: string; ours: RegExp }): string[] {
  const file = 'common/common.h';
  const text = textIn(source, { file, pattern: new RegExp(String.raw`${options.name}\s*=\s*"([^"]+)"`) });
  const theirs = new RegExp(text.replaceAll('\\\\', '\\'));
  return tensorNamesOf(source)
    .map((name) => `${name}.weight`)
    .filter((name) => theirs.test(name) !== options.ours.test(name))
    .map((name) => `\`${name}\`: ${options.name} ${theirs.test(name) ? 'takes' : 'leaves'} it, llama-webui does not`);
}

function constantGaps(source: Checkout): string[] {
  const lazy = textIn(source, { file: 'src/llama-model-loader.cpp', pattern: /auto_min_size\s*=\s*([^;]+);/ });
  const copies = textIn(source, { file: 'ggml/src/ggml-backend.cpp', pattern: /define GGML_SCHED_MAX_COPIES\s+(\d+)/ });
  const slots = textIn(source, {
    file: 'tools/server/server.cpp',
    pattern: /n_parallel is set to auto, using n_parallel = (\d+)/,
  });
  return [
    ...differs({
      what: 'bytes above which a table is read on demand',
      theirs: product(lazy),
      ours: String(LAZY_MIN_BYTES),
    }),
    ...differs({ what: 'copies of a pipeline between cards', theirs: copies, ours: String(PIPELINE_COPIES) }),
    ...differs({ what: 'slots of a server that is not told', theirs: slots, ours: String(SERVER_SLOTS) }),
    ...patternGaps(source, { name: 'LLM_FFN_EXPS_REGEX', ours: EXPERT_TENSORS }),
    ...patternGaps(source, { name: 'LLM_FFN_DENSE_REGEX', ours: DENSE_FFN }),
    ...Array.from(draftPrefixesOf(source)).flatMap(([type, prefix]) =>
      differs({ what: `draft model \`${prefix}\``, theirs: type, ours: draftTypeOf(`${prefix}model.gguf`) }),
    ),
  ];
}

export interface Section {
  readonly title: string;
  /** Where the tables are. */
  readonly files: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  /** Why llama.cpp's source could not be read, null when it was. */
  readonly unreadable: string | null;
}

/** Every comparison with `source`: one that cannot be made does not hide the others. */
export function compareTables(source: Checkout): Section[] {
  const section = (title: string, files: string[], gapsOf: () => string[]): Section => {
    try {
      return { title, files, gaps: gapsOf(), unreadable: null };
    } catch (error) {
      // A file that moved, or one that no longer says it
      if (!(error instanceof UnreadableSource) && !(error instanceof Error && 'code' in error)) throw error;
      return { title, files, gaps: [], unreadable: error.message };
    }
  };
  return [
    section(
      'Architectures',
      ['app/server/models/gguf.ts', 'app/server/tuning/memory.ts', 'scripts/ci/llama-tables.ts'],
      () => archGaps(archsOf(source), TABLES),
    ),
    section('Quantizations', ['app/server/models/ggml.ts'], () => typeGaps(source)),
    section(
      'Constants',
      [
        'app/server/tuning/memory.ts',
        'app/server/models/sizes.ts',
        'app/server/memory/layout.ts',
        'packages/webui-shared/src/llama/drafts.ts',
      ],
      () => constantGaps(source),
    ),
  ];
}

export const isUpToDate = (sections: ReadonlyArray<Section>): boolean =>
  sections.every(({ gaps, unreadable }) => gaps.length === 0 && unreadable === null);

/** The report, in Markdown. */
export function reportOf(sections: ReadonlyArray<Section>): string {
  const lines = ['## Tables copied from llama.cpp', ''];
  if (isUpToDate(sections)) return [...lines, 'They all match its source.', ''].join('\n');
  for (const { title, files, gaps, unreadable } of sections) {
    if (gaps.length === 0 && unreadable === null) continue;
    lines.push(`### ${title}`, '', `In ${files.map((file) => `\`${file}\``).join(', ')}.`, '');
    if (unreadable !== null)
      lines.push(`Not compared, \`scripts/ci/llama-source.ts\` no longer reads llama.cpp's source: ${unreadable}.`);
    lines.push(...gaps.map((gap) => `- ${gap}`), '');
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { llama: { type: 'string' }, summary: { type: 'string' } } });
  const { llama, summary } = values;
  if (llama === undefined) {
    console.error('usage: node scripts/ci/llama-tables.ts --llama <llama.cpp checkout> [--summary <file>]');
    process.exit(2);
  }
  const sections = compareTables({
    read: (path) => readFileSync(join(llama, path), 'utf8'),
    list: (folder) => readdirSync(join(llama, folder)),
  });
  const report = reportOf(sections);
  console.log(report);
  if (summary !== undefined) appendFileSync(summary, report);
  if (!isUpToDate(sections)) process.exitCode = 1;
}
