import { GGMLFileQuantizationType, GGMLQuantizationType } from '@huggingface/gguf';

/*
 * The names of llama.cpp's types that `@huggingface/gguf` does not have yet (`ggml_type` of `ggml.h` and `llama_ftype`
 * of `llama.h`, read at 4943bdb97).
 */

const TENSOR_TYPES: Readonly<Record<number, string>> = { 43: 'F8_E4M3', 143: 'PTQ1_0' };
const FILE_TYPES: Readonly<Record<number, string>> = { 42: 'F8_E4M3', 143: 'PTQ1_0' };

/** The name of a tensor's type (`Q4_K`), `undefined` for one that is not known. */
export const tensorTypeName = (dtype: number): string | undefined => GGMLQuantizationType[dtype] ?? TENSOR_TYPES[dtype];

/** The name of a file's quantization (`general.file_type`: `Q4_K_M`), `undefined` for one that is not known. */
export const fileTypeName = (ftype: number): string | undefined => GGMLFileQuantizationType[ftype] ?? FILE_TYPES[ftype];

/** Elements of a block, for the types whose name does not tell. */
const BLOCKS: Readonly<Record<string, number>> = { Q1_0: 128, PTQ1_0: 128, Q2_0: 64, NVFP4: 64, IQ4_NL: 32 };

/** Elements of a block of `dtype`: 256 for the K-quants and those with an importance matrix, 32 for the older ones. */
export const blockSize = (dtype: number): number => {
  const type = tensorTypeName(dtype) ?? '';
  if (/^(?:B?F|I)\d/.test(type)) return 1;
  return BLOCKS[type] ?? (/_K$|^[IT]Q/.test(type) ? 256 : 32);
};
