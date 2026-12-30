/**
 * Reads the facts llama-webui copies by hand out of a llama.cpp checkout (`scripts/ci/llama-tables.ts` compares them).
 * It is plain text matching on C++: each reader throws `UnreadableSource` when it finds nothing, so that a file
 * llama.cpp moved or rewrote is an error, never a table that seems up to date.
 */

/** llama.cpp no longer says a thing the way this reader expects it. */
export class UnreadableSource extends Error {
  override name = 'UnreadableSource';
}

/** A llama.cpp checkout: the text of a file, and the files of a folder, by their path from its root. */
export interface Checkout {
  readonly read: (path: string) => string;
  readonly list: (folder: string) => ReadonlyArray<string>;
}

const found = <T>(items: ReadonlyArray<T>, what: string): ReadonlyArray<T> => {
  if (items.length === 0) throw new UnreadableSource(`no ${what}`);
  return items;
};

const withoutComments = (text: string): string => text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

export interface Arch {
  readonly name: string;
  /**
   * How it finds its sliding-window layers, in the words of `periodText` for a period it gives; `its own code` when it
   * sets the flag of each layer itself; several, joined by `or`, when it depends on the model; null when the header
   * lists them or there is no window.
   */
  readonly window: string | null;
  /** Householder reflections of its recurrent layers, null when it sets none. */
  readonly householders: number | null;
  /** It reads its per-layer embedding table on demand (`TENSOR_READ_LAZY`). */
  readonly lazy: boolean;
  /** The caches of its own it creates (`llama_kv_cache_dsv4`…), instead of those every architecture shares. */
  readonly caches: ReadonlyArray<string>;
}

/** The caches `llama_model::create_memory` gives an architecture by its kind. */
const SHARED_CACHES = new Set([
  'llama_kv_cache',
  'llama_kv_cache_iswa',
  'llama_memory_recurrent',
  'llama_memory_hybrid',
  'llama_memory_hybrid_iswa',
]);

const NO_CACHE = '{ return nullptr; }';

/** The methods of the `llama_model_*` classes, by class then by name, and the class each one extends. */
function modelClasses(source: Checkout) {
  const methods = new Map<string, Map<string, string>>();
  for (const file of source.list('src/models').filter((name) => name.endsWith('.cpp'))) {
    const text = withoutComments(source.read(`src/models/${file}`));
    for (const m of text.matchAll(/^[^\s#}][^\n;{}]*?\b(llama_model_\w+)::(\w+)\([^;{}]*\{[\s\S]*?^\}/gm)) {
      const own = methods.get(m[1]!) ?? new Map<string, string>();
      own.set(m[2]!, `${own.get(m[2]!) ?? ''}${m[0]}`);
      methods.set(m[1]!, own);
    }
  }
  const header = withoutComments(source.read('src/models/models.h'));
  // A model without a cache says it in the header
  for (const m of header.matchAll(/^struct (llama_model_\w+) [\s\S]*?^\};/gm)) {
    if (!/\bcreate_memory\([^;{}]*\{\s*return nullptr;\s*\}/.test(m[0])) continue;
    const own = methods.get(m[1]!) ?? new Map<string, string>();
    methods.set(m[1]!, own.set('create_memory', NO_CACHE));
  }
  const parents = new Map(
    Array.from(
      header.matchAll(/^struct (llama_model_\w+) : public (llama_model_\w+)/gm),
      (m) => [m[1]!, m[2]!] as const,
    ),
  );
  found([...methods], 'method of a model in src/models');
  found([...parents], 'model class in src/models/models.h');

  /** The text of a method, inherited or not, with that of the methods of a model it calls. */
  const bodyOf = (name: string, method: string, seen = new Set<string>()): string => {
    if (seen.has(`${name}::${method}`)) return '';
    seen.add(`${name}::${method}`);
    const own = methods.get(name)?.get(method);
    const parent = parents.get(name);
    if (own === undefined) return parent === undefined ? '' : bodyOf(parent, method, seen);
    const inside = own.slice(own.indexOf('{'));
    const named = Array.from(inside.matchAll(/\b(llama_model_\w+)::(\w+)\(/g), (m) => bodyOf(m[1]!, m[2]!, seen));
    const helpers = Array.from(inside.matchAll(/(?<![\w:.>])(load_\w+)\(/g), (m) =>
      m[1] === 'load_swa_pattern' ? '' : bodyOf(name, m[1]!, seen),
    );
    return [inside, ...named, ...helpers].join('\n');
  };
  return { parents, bodyOf };
}

/** A sliding-window period in words: `every 4` layers one is not in the window, the last or the first. */
export const periodText = (options: { readonly period: number; readonly denseFirst?: boolean }): string =>
  `every ${options.period}${options.denseFirst === true ? ', the first' : ''}`;

function windowOf(hparams: string): string | null {
  const calls = Array.from(
    hparams.matchAll(/\b(?:load_swa_pattern\(\s*ml\s*,|set_swa_pattern\()([^;]*)\)\s*;/g),
    (m) => {
      const args = /^\s*(\d+)\s*(?:,\s*(true|false)\s*)?$/.exec(m[1]!);
      if (args === null) throw new UnreadableSource(`a sliding-window period that is not a number: ${m[0]}`);
      return periodText({ period: Number(args[1]), denseFirst: args[2] === 'true' });
    },
  );
  const listed = /\bget(?:_key_or)?_arr\(\s*LLM_KV_ATTENTION_SLIDING_WINDOW_PATTERN\b/.test(hparams);
  // Where the header also lists the layers, the list comes first, here as in llama-webui
  if (calls.length > 0) return [...new Set(calls)].join(' or ');
  if (listed) return null;
  if (/\bis_swa_impl\[[^\]]+\]\s*=[^=]/.test(hparams)) return 'its own code';
  // It reads the size of the window and marks no layer
  return /\bLLM_KV_ATTENTION_SLIDING_WINDOW\b/.test(hparams) ? periodText({ period: 1 }) : null;
}

/** Every architecture llama.cpp loads. */
export function archsOf(source: Checkout): ReadonlyArray<Arch> {
  const names = new Map(
    Array.from(
      withoutComments(source.read('src/llama-arch.cpp')).matchAll(/\{\s*(LLM_ARCH_\w+)\s*,\s*"([^"]+)"\s*\}/g),
      (m) => [m[1]!, m[2]!] as const,
    ),
  );
  found([...names], 'architecture name in src/llama-arch.cpp');
  const { parents, bodyOf } = modelClasses(source);
  const archs: Arch[] = [];
  const model = withoutComments(source.read('src/llama-model.cpp'));
  for (const m of model.matchAll(/((?:case LLM_ARCH_\w+:\s*)+)return new (llama_model_\w+)\(/g)) {
    const type = m[2]!;
    if (!parents.has(type)) throw new UnreadableSource(`no class ${type} in src/models/models.h`);
    const hparams = bodyOf(type, 'load_arch_hparams');
    if (hparams === '') throw new UnreadableSource(`no ${type}::load_arch_hparams in src/models`);
    const create = bodyOf(type, 'create_memory');
    const memory = create === NO_CACHE ? '' : `${create}\n${bodyOf(type, 'get_memory_layers')}`;
    const caches = new Set(Array.from(memory.matchAll(/\bnew (llama_(?:kv_cache|memory)\w*)\(/g), (c) => c[1]!));
    if (/\buse_idx\s*=\s*true/.test(memory)) caches.add('llama_memory_hybrid_idx');
    const householders = /\bssm_householder_count\s*=\s*(\d+)/.exec(hparams);
    for (const arch of m[1]!.matchAll(/LLM_ARCH_\w+/g)) {
      const name = names.get(arch[0]);
      if (name === undefined) throw new UnreadableSource(`no name for ${arch[0]} in src/llama-arch.cpp`);
      archs.push({
        name,
        window: windowOf(hparams),
        householders: householders === null ? null : Number(householders[1]),
        lazy: /\bTENSOR_READ_LAZY\b/.test(bodyOf(type, 'load_arch_tensors')),
        caches: [...caches].filter((cache) => !SHARED_CACHES.has(cache)),
      });
    }
  }
  return found(archs, 'architecture in the switch of src/llama-model.cpp');
}

/** The members of a C enum by value, their name being the first group of `member`; those it does not match are left out. */
function enumOf(
  source: Checkout,
  options: { file: string; name: string; member: RegExp },
): ReadonlyMap<number, string> {
  const { file, name, member } = options;
  const body = new RegExp(String.raw`\benum ${name}\s*\{([^}]*)\}`).exec(withoutComments(source.read(file)))?.[1] ?? '';
  const values = new Map<number, string>();
  let next = 0;
  for (const text of body.split(',').filter((part) => part.trim() !== '')) {
    const parts = /^\s*(\w+)\s*(?:=\s*(\d+)\s*)?$/.exec(text);
    if (parts === null) throw new UnreadableSource(`a member of ${name} is not a number: ${text.trim()}`);
    // A member without a value is one more than the one before
    const value = parts[2] === undefined ? next : Number(parts[2]);
    next = value + 1;
    const known = member.exec(parts[1]!)?.[1];
    if (known !== undefined) values.set(value, known);
  }
  found([...values], `member of ${name} in ${file}`);
  return values;
}

/** The types of a tensor (`ggml_type`), and the elements of a block of each. */
export function tensorTypesOf(
  source: Checkout,
): ReadonlyMap<number, { readonly name: string; readonly block: number }> {
  const types = enumOf(source, {
    file: 'ggml/include/ggml.h',
    name: 'ggml_type',
    member: /^GGML_TYPE_(?!COUNT$)(\w+)$/,
  });
  const sizes = new Map(
    Array.from(source.read('ggml/src/ggml-common.h').matchAll(/^#define (QK\w+)\s+(\d+)\s*(?:\/\/.*)?$/gm), (m) => [
      m[1]!,
      Number(m[2]),
    ]),
  );
  const blocks = new Map(
    Array.from(
      withoutComments(source.read('ggml/src/ggml.c')).matchAll(
        /\[GGML_TYPE_(?!COUNT\b)(\w+)\]\s*=\s*\{[^}]*?\.blck_size\s*=\s*(\w+)/g,
      ),
      (m) => [m[1]!, /^\d+$/.test(m[2]!) ? Number(m[2]) : sizes.get(m[2]!)] as const,
    ),
  );
  return new Map(
    Array.from(types, ([value, name]) => {
      const block = blocks.get(name);
      if (block === undefined) throw new UnreadableSource(`no block size for GGML_TYPE_${name} in ggml/src/ggml.c`);
      return [value, { name, block }] as const;
    }),
  );
}

/** The quantizations of a file (`llama_ftype`): `Q4_K_M` for `LLAMA_FTYPE_MOSTLY_Q4_K_M`. */
export const fileTypesOf = (source: Checkout): ReadonlyMap<number, string> =>
  enumOf(source, { file: 'include/llama.h', name: 'llama_ftype', member: /^LLAMA_FTYPE_(?:ALL|MOSTLY)_(\w+)$/ });

/** The name of every tensor llama.cpp knows, for the first layer (`blk.0.ffn_gate_exps`). */
export const tensorNamesOf = (source: Checkout): ReadonlyArray<string> =>
  found(
    Array.from(
      withoutComments(source.read('src/llama-arch.cpp')).matchAll(/\{\s*LLM_TENSOR_\w+\s*,\s*"([^"]+)"/g),
      (m) => m[1]!.replaceAll('%d', '0'),
    ),
    'tensor name in src/llama-arch.cpp',
  );

/** The prefix of the file of each kind of draft model, by its name (`mtp`: `mtp-`). */
export const draftPrefixesOf = (source: Checkout): ReadonlyMap<string, string> =>
  new Map(
    found(
      Array.from(
        source.read('common/download.cpp').matchAll(/\{\s*"(\w+)"\s*,\s*"(\w+-)"\s*,\s*true\s*,/g),
        (m) => [m[1]!, m[2]!] as const,
      ),
      'draft model in common/download.cpp',
    ),
  );

/** The first group of `pattern` in a file. */
export function textIn(source: Checkout, options: { file: string; pattern: RegExp }): string {
  const text = options.pattern.exec(source.read(options.file))?.[1];
  if (text === undefined) throw new UnreadableSource(`${options.pattern.source} matches nothing in ${options.file}`);
  return text;
}
