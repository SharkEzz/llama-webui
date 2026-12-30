import { expect, test } from 'vitest';
import {
  archsOf,
  type Checkout,
  draftPrefixesOf,
  fileTypesOf,
  tensorNamesOf,
  tensorTypesOf,
  textIn,
  UnreadableSource,
} from './llama-source.ts';

/** A llama.cpp of a few files, written the way its source is. */
const LLAMA: Readonly<Record<string, string>> = {
  'src/llama-arch.cpp': `
static const std::map<llm_arch, const char *> LLM_ARCH_NAMES = {
    { LLM_ARCH_LLAMA,  "llama"      },
    { LLM_ARCH_GPT,    "gpt-oss"    },
    { LLM_ARCH_SMALL,  "small"      },
    { LLM_ARCH_LISTED, "listed"     },
    { LLM_ARCH_OWN,    "own"        },
    { LLM_ARCH_SIZE,   "size"       },
    { LLM_ARCH_DS4,    "deepseek4"  },
    { LLM_ARCH_DS41,   "deepseek41" },
    { LLM_ARCH_CLF,    "classifier" },
};
static const std::map<llm_tensor, const char *> LLM_TENSOR_NAMES = {
    { LLM_TENSOR_TOKEN_EMBD,    "token_embd" },
    { LLM_TENSOR_FFN_GATE_EXPS, "blk.%d.ffn_gate_exps" },
};`,
  'src/llama-model.cpp': `
llama_model * llama_model_create(llm_arch arch, const llama_model_params & params) {
    switch (arch) {
        case LLM_ARCH_LLAMA:
            return new llama_model_llama(params);
        case LLM_ARCH_GPT:
            return new llama_model_gpt(params);
        case LLM_ARCH_SMALL:
            return new llama_model_small(params);
        case LLM_ARCH_LISTED:
            return new llama_model_listed(params);
        case LLM_ARCH_OWN:
            return new llama_model_own(params);
        case LLM_ARCH_SIZE:
            return new llama_model_size(params);
        case LLM_ARCH_DS4:
            return new llama_model_ds4(params);
        case LLM_ARCH_DS41:
            return new llama_model_ds41(params);
        case LLM_ARCH_CLF:
            return new llama_model_clf(params);
    }
}`,
  'src/models/models.h': `
struct llama_model_llama : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_gpt : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_small : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_listed : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_own : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_size : public llama_model_base {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_ds4 : public llama_model_base {
    llama_memory_i * create_memory(const llama_memory_params & params, const llama_cparams & cparams) const override;
};

struct llama_model_ds41 : public llama_model_ds4 {
    void load_arch_hparams(llama_model_loader & ml) override;
};

struct llama_model_clf : public llama_model_ds41 {
    llama_memory_i * create_memory(const llama_memory_params &, const llama_cparams &) const override { return nullptr; }
};`,
  'src/models/plain.cpp': `
void llama_model_llama::load_arch_hparams(llama_model_loader & ml) {
    // load_swa_pattern(ml, 9);
    ml.get_key(LLM_KV_ATTENTION_LAYERNORM_RMS_EPS, hparams.f_norm_rms_eps);
}

void llama_model_gpt::load_arch_hparams(llama_model_loader & ml) {
    ml.get_key(LLM_KV_ATTENTION_SLIDING_WINDOW, hparams.n_swa);
    load_swa_pattern(ml, 2);
}

void llama_model_small::load_arch_hparams(llama_model_loader & ml) {
    load_swa_pattern(ml, 4, /*dense_first=*/true);
    hparams.ssm_householder_count = 3;
}

void llama_model_listed::load_arch_hparams(llama_model_loader & ml) {
    ml.get_key(LLM_KV_ATTENTION_SLIDING_WINDOW, hparams.n_swa);
    ml.get_arr(LLM_KV_ATTENTION_SLIDING_WINDOW_PATTERN, hparams.is_swa_impl);
}

void llama_model_own::load_arch_hparams(llama_model_loader & ml) {
    for (uint32_t il = 0; il < hparams.n_layer(); ++il) {
        hparams.is_swa_impl[il] = !hparams.is_recr_impl[il];
    }
}

void llama_model_size::load_arch_hparams(llama_model_loader & ml) {
    ml.get_key(LLM_KV_ATTENTION_SLIDING_WINDOW, hparams.n_swa);
}`,
  'src/models/ds.cpp': `
void llama_model_base::load_hparams_ds(llama_model_loader & ml) {
    hparams.set_swa_pattern(0);
}

void llama_model_ds4::load_arch_hparams(llama_model_loader & ml) {
    hparams.set_swa_pattern(0);
}

llama_memory_i * llama_model_ds4::create_memory(const llama_memory_params & params, const llama_cparams & cparams) const {
    if (params.draft) {
        return new llama_kv_cache_iswa(*this);
    }
    return new llama_kv_cache_dsv4(*this);
}

void llama_model_ds41::load_arch_hparams(llama_model_loader & ml) {
    llama_model_ds4::load_arch_hparams(ml);
}

void llama_model_ds41::load_arch_tensors(llama_model_loader & ml) {
    per_layer_tok_embd = create_tensor(tn(LLM_TENSOR_PLE, "weight"), {n_embd}, TENSOR_READ_LAZY);
}`,
  'ggml/include/ggml.h': `
enum ggml_type {
    GGML_TYPE_F32     = 0,
    GGML_TYPE_Q4_0    = 2,
    // GGML_TYPE_Q4_2 = 4, support has been removed
    GGML_TYPE_Q4_K    = 12,
    GGML_TYPE_NEXT,
    GGML_TYPE_COUNT,
};`,
  'ggml/src/ggml-common.h': '#define QK_K 256\n#define QK4_0 32 // a block\n',
  'ggml/src/ggml.c': `
static const struct ggml_type_traits type_traits[GGML_TYPE_COUNT] = {
    [GGML_TYPE_F32] = {
        .type_name = "f32",
        .blck_size = 1,
    },
    [GGML_TYPE_Q4_0] = {
        .blck_size = QK4_0,
    },
    [GGML_TYPE_Q4_K] = {
        .blck_size = QK_K,
    },
    [GGML_TYPE_NEXT] = {
        .blck_size = 64,
    },
};`,
  'include/llama.h': `
enum llama_ftype {
    LLAMA_FTYPE_ALL_F32       = 0,
    LLAMA_FTYPE_MOSTLY_Q4_K_M = 15, // except 1d tensors
    // LLAMA_FTYPE_MOSTLY_Q4_2 = 5, // support has been removed
    LLAMA_FTYPE_GUESSED       = 1024,
};`,
  'common/download.cpp': `
static const std::vector<common_download_sidecar> sidecars = {
    { "mmproj", "mmproj",  false, &a, &b },
    { "mtp",    "mtp-",    true,  &a, &b },
};`,
};

/** The checkout of `LLAMA`, with some of its files changed. */
const checkout = (changed: Readonly<Record<string, string>> = {}): Checkout => {
  const files = { ...LLAMA, ...changed };
  return {
    read: (path) => files[path] ?? '',
    list: (folder) =>
      Object.keys(files)
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => path.slice(folder.length + 1)),
  };
};

const archs = (source = checkout()) => new Map(archsOf(source).map((arch) => [arch.name, arch]));

test('the sliding window of an architecture: its period, its own code, the list of the header or none', () => {
  expect(Object.fromEntries(Array.from(archs(), ([name, { window }]) => [name, window]))).toEqual({
    llama: null,
    'gpt-oss': 'every 2',
    small: 'every 4, the first',
    listed: null,
    own: 'its own code',
    size: 'every 1',
    deepseek4: 'every 0',
    deepseek41: 'every 0',
    classifier: 'every 0',
  });
});

test('what an architecture inherits: the cache and the tensors of the class it extends', () => {
  const read = archs();
  expect(read.get('deepseek4')).toMatchObject({ caches: ['llama_kv_cache_dsv4'], lazy: false });
  expect(read.get('deepseek41')).toMatchObject({ caches: ['llama_kv_cache_dsv4'], lazy: true });
  // It says in the header that it has no cache.
  expect(read.get('classifier')).toMatchObject({ caches: [], lazy: true });
  expect(read.get('small')?.householders).toBe(3);
  expect(read.get('llama')).toEqual({ name: 'llama', window: null, householders: null, lazy: false, caches: [] });
});

test('the types, without those llama.cpp removed', () => {
  expect(Array.from(tensorTypesOf(checkout()))).toEqual([
    [0, { name: 'F32', block: 1 }],
    [2, { name: 'Q4_0', block: 32 }],
    [12, { name: 'Q4_K', block: 256 }],
    // One more than the one before, as in C.
    [13, { name: 'NEXT', block: 64 }],
  ]);
  expect(Array.from(fileTypesOf(checkout()))).toEqual([
    [0, 'F32'],
    [15, 'Q4_K_M'],
  ]);
});

test('the tensors and the draft models', () => {
  expect(tensorNamesOf(checkout())).toEqual(['token_embd', 'blk.0.ffn_gate_exps']);
  expect(Array.from(draftPrefixesOf(checkout()))).toEqual([['mtp', 'mtp-']]);
});

test('a source written in another way is an error, never an empty table', () => {
  const model = 'src/models/plain.cpp';
  expect(() => archsOf(checkout({ 'src/llama-arch.cpp': '' }))).toThrow(UnreadableSource);
  expect(() => archsOf(checkout({ 'src/llama-model.cpp': '' }))).toThrow(UnreadableSource);
  expect(() => archsOf(checkout({ 'src/models/models.h': '' }))).toThrow(UnreadableSource);
  expect(() => archsOf(checkout({ [model]: LLAMA[model]!.replace('llama_model_gpt::', 'gpt::') }))).toThrow(
    'no llama_model_gpt::load_arch_hparams in src/models',
  );
  expect(() => archsOf(checkout({ [model]: LLAMA[model]!.replace('(ml, 2)', '(ml, PERIOD)') }))).toThrow(
    'a sliding-window period that is not a number',
  );
  expect(() => tensorTypesOf(checkout({ 'ggml/src/ggml-common.h': '' }))).toThrow('no block size for GGML_TYPE_Q4_0');
  expect(() => fileTypesOf(checkout({ 'include/llama.h': '' }))).toThrow(UnreadableSource);
  expect(() => textIn(checkout(), { file: 'include/llama.h', pattern: /LLAMA_SLOTS (\d+)/ })).toThrow(
    'LLAMA_SLOTS (\\d+) matches nothing in include/llama.h',
  );
});
