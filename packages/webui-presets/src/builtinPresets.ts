import { PRESET_IDS, type PresetId } from '@llama-webui/shared';
import { Array as Arr, Option } from 'effect';
import { type Compiled, compile } from './checker.ts';

export interface BuiltinPreset {
  readonly id: PresetId;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly compiled: Compiled;
}

/** The search space every shipped preset sweeps: the experts on the CPU around the estimate, and the device sets. */
const SWEEPS = `sweep ncmoe = if estimate.ncmoe > 0 then around(estimate.ncmoe, 4, 8) else []
sweep dev = deviceSets(estimate.dev)
`;

/** The sources of the shipped presets, in the order of `PRESET_IDS`. */
const SOURCES: Readonly<Record<PresetId, string>> = {
  chat: `preset "Responsive chat"
description "generation throughput first, 32k context"
ctxTarget = 32768
ctxMin = 8192
kvPreferred = f16
ub = 512
${SWEEPS}score = tg
`,
  agent: `preset "Agent & RAG"
description "long prompts: prompt processing and generation"
ctxTarget = 65536
ctxMin = 16384
kvPreferred = q8_0
ub = 2048
${SWEEPS}sweep ub = [512, 2048]
score = 0.6 * pp + 0.4 * tg
`,
  context: `preset "Max context"
description "the largest context that fits, then generation"
ctxTarget = unlimited
ctxMin = 8192
kvPreferred = q8_0
ub = 512
${SWEEPS}score = ctx * 1000000 + tg
`,
  fit: `preset "Make the model fit"
description "get it to start and reply, even slowly"
ctxTarget = 8192
ctxMin = 8192
kvPreferred = q8_0
ub = 512
${SWEEPS}score = tg
`,
  big: `preset "100 GB model"
description "MoE experts in RAM, attention and norms on all cards"
ctxTarget = 32768
ctxMin = 8192
kvPreferred = q8_0
ub = 512
placement = wide
ramOverflow = allow
${SWEEPS}score = tg
`,
};

let compiled: ReadonlyArray<BuiltinPreset> | undefined;

/** The five shipped presets, in the order of `PRESET_IDS`, compiled on first use. */
export const builtinPresets = (): ReadonlyArray<BuiltinPreset> => {
  compiled ??= Arr.map(PRESET_IDS, (id) => {
    const source = SOURCES[id];
    const c = compile(source);
    return { id, name: c.name, description: c.description, source, compiled: c };
  });
  return compiled;
};

/** The shipped preset of an id (every id of `PresetId` has one). */
export const builtinPreset = (id: PresetId): BuiltinPreset =>
  Option.getOrThrowWith(
    Arr.findFirst(builtinPresets(), (p) => p.id === id),
    () => new Error(`unknown preset: ${id}`),
  );
