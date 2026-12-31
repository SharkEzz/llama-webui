// What the tensors of a GGUF are for, from the names llama.cpp gives them (`LLM_TENSOR_NAMES` of src/llama-arch.cpp).

/** What `--n-cpu-moe` moves to the CPU (llama.cpp: `ffn_(up|down|gate_up|gate)_(ch|)exps`); shared experts (`_shexp`) stay. */
export const EXPERT_TENSORS = /ffn_(gate|up|down|gate_up)_(ch)?exps/;

/** What a tensor of a layer does. */
export type LayerRole = 'experts' | 'norm' | 'ssm' | 'attention' | 'ffn';

/** The first that matches wins: `attn_output_norm` is a norm, `ffn_down_exps` the experts. */
const ROLES: readonly (readonly [RegExp, LayerRole])[] = [
  [EXPERT_TENSORS, 'experts'],
  [/norm|_scale$/, 'norm'],
  [/^ssm|linear_attn/, 'ssm'],
  [/^(?:cross_)?attn|^indexer/, 'attention'],
  [/^ffn|^exp_probs/, 'ffn'],
];

/**
 * The role of a tensor of a layer, from its name without `blk.<n>.` (`attn_q.weight`), or from the start of one as
 * someone types it (`attn`); null for a name that tells none.
 */
export const layerRole = (name: string): LayerRole | null => ROLES.find(([re]) => re.test(name))?.[1] ?? null;
