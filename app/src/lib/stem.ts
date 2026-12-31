import { fileName } from '@llama-webui/shared';

/** The name of a model from its path: its file's, without the folder, the extension nor the number of a shard. */
export const stem = (path: string) => fileName(path).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '');
