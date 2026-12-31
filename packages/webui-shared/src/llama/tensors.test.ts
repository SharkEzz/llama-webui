import { expect, test } from 'vitest';
import { layerRole } from './tensors.ts';

test('layerRole reads the role of a tensor of a layer from its name', () => {
  const roles = (...names: string[]) => names.map(layerRole);
  expect(roles('ffn_down_exps.weight', 'ffn_gate_up_exps.weight', 'ffn_up_chexps.weight')).toEqual(
    Array.from({ length: 3 }, () => 'experts'),
  );
  expect(roles('attn_output_norm.weight', 'ffn_norm_exps.weight', 'layer_output_scale')).toEqual(
    Array.from({ length: 3 }, () => 'norm'),
  );
  expect(roles('ssm_out.weight', 'linear_attn_q.weight')).toEqual(['ssm', 'ssm']);
  expect(roles('attn_q.weight', 'cross_attn_k.weight', 'indexer.k_proj', 'indexer_compressor_kv')).toEqual(
    Array.from({ length: 4 }, () => 'attention'),
  );
  expect(roles('ffn_down_shexp.weight', 'ffn_exp_embd.weight', 'ffn.act', 'exp_probs_b.bias')).toEqual(
    Array.from({ length: 4 }, () => 'ffn'),
  );
  expect(roles('ple_key.weight', 'hc_attn_up.weight')).toEqual([null, null]);
});
