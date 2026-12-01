// What the completion and the hover say of each name of the language: one sentence each, from the guide
// (site/content/docs/guides/presets.mdx).
import { Array as Arr, String as Str } from 'effect';
import { dual } from 'effect/Function';
import type { ObjectiveName, StatementWord } from './ast.ts';
import type { Param, Signature } from './signatures.ts';
import { show, symbols, type Type } from './types.ts';

export const STATEMENT_DOCS: Readonly<Record<StatementWord, string>> = {
  preset: 'The name of the preset, required, up to 80 characters.',
  description: 'The line shown under the name.',
  let: 'A name for a value, read by the lines below it.',
  pin: 'Fixes one parameter of the recommendation, as a pin set by hand would; a pin of yours wins over it.',
  flag: 'Adds a llama-server flag, written as on the command line, alone or with its value.',
  env: 'Adds an environment variable to llama-server.',
  sweep: 'The values a sweep tries for one field; `[]` adds nothing.',
  score: 'How a sweep ranks its runs, higher first: `tg` without it.',
};

export const OBJECTIVE_DOCS: Readonly<Record<ObjectiveName, string>> = {
  ctxTarget: 'The context the estimator aims for, or `unlimited` for the largest that fits: 32,768 without it.',
  ctxMin:
    'The smallest context the estimator accepts before it tries another placement; a sweep is planned at it: 8,192 without it.',
  kvPreferred: 'The KV cache type the estimator tries first, `f16` or `q8_0`: `q8_0` without it.',
  ub: 'The micro-batch (`-ub`) the estimator plans with: 512 without it.',
  placement: '`wide` spreads the model over every card with the MoE experts in RAM: `auto` without it.',
  ramOverflow: '`allow` accepts weights beyond the available RAM, read again from disk: `refuse` without it.',
};

export const ROOT_DOCS: Readonly<Record<string, string>> = {
  devices:
    'Every device `llama-bench --list-devices` lists, with its `role`: `gpu`, `duplicate`, `integrated` or `host`.',
  gpus: "The dedicated cards the estimator places the model on, in llama.cpp's order.",
  cpu: 'The processor: its model, cores, threads, NUMA nodes and flags.',
  ram: 'The memory of the machine: `totalBytes` and `availableBytes`.',
  model: 'The chosen model: its name, architecture, quantization, size, context length and shape.',
  software: "The build, commit, backends and `--help` flags of llama.cpp, and llama-webui's version.",
  estimate:
    'What the estimator chose: `ok`, `ctx`, `ncmoe`, `ub`, `t`, `b`, `kv`, `dev`, `ramOverflowBytes`, `verdict`.',
  pp: 'The prompt speed of the run, in tokens per second.',
  tg: 'The generation speed of the run, in tokens per second.',
  ctx: 'The context of the sweep.',
  vramPeakMib: 'The VRAM the run held at its peak, summed over its cards, in MiB; it may be unknown.',
  draftAcceptPct: 'The share of drafted tokens accepted with speculative decoding; it may be unknown.',
};

export const IT_DOC = 'The item of the innermost `where`, `map` or `sort by`.';

/** A type as the completion and the hover show it: `show` without its article (`number`, `list of numbers`). */
export const shown = (t: Type): string => Str.replace(/^an? /, '')(show(t));

/** A placeholder for the item of a list, as a signature names it. */
const ITEM = symbols(['item']);
const paramText = (p: Param): string => {
  switch (p._tag) {
    case 'Type':
      // Symbols between the commas of the parameters: `f16|q8_0`
      return p.type._tag === 'Symbols' ? Arr.join(p.type.names, '|') : shown(p.type);
    case 'AnyList':
      return 'list';
    case 'ItemOfFirst':
      return 'item';
    case 'MaybeUnknown':
      return 'value';
  }
};

/** A builtin as the completion and the hover show it, by its name: `count(list) → number`. */
export const signatureText: {
  (name: string): (sig: Signature) => string;
  (sig: Signature, name: string): string;
} = dual(2, (sig: Signature, name: string): string => {
  const result = typeof sig.result === 'function' ? sig.result({ _tag: 'List', of: ITEM }) : sig.result;
  return `${name}(${Arr.join(Arr.map(sig.params, paramText), ', ')}) → ${shown(result)}`;
});
