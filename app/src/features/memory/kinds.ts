import { layerRole, MEMORY_KIND_LABEL, type MemoryKind, type MemoryMap } from '@llama-webui/shared';

/** From the bottom of a layer to its top: the same place in every layer, whatever its size. */
export const KIND_ORDER: readonly MemoryKind[] = [
  'experts',
  'ffn',
  'attention',
  'ssm',
  'norm',
  'kv',
  'state',
  'embedding',
  'on-demand',
  'output',
];

/** The kinds a map holds. */
export const kindsOf = (map: MemoryMap): ReadonlySet<MemoryKind> =>
  new Set(map.devices.flatMap((d) => d.groups.map((g) => g.kind)));

/** The chosen kinds that `map` still holds, null for all: one that is gone has no button to give it up. */
export function kindsIn(map: MemoryMap, chosen: ReadonlySet<MemoryKind> | null): ReadonlySet<MemoryKind> | null {
  const present = kindsOf(map);
  const left = [...(chosen ?? [])].filter((kind) => present.has(kind));
  if (left.length === 0) return null;
  return left.length === chosen?.size ? chosen : new Set(left);
}

/** What a drawn part looks like: a color, hatched for a cache. */
export interface Look {
  color: string;
  hatched: boolean;
}

const solid = (color: string): Look => ({ color, hatched: false });
const NEUTRAL = 'var(--muted-foreground)';

/**
 * The four roles of a layer have the four chart colors, told apart in pairs whatever their order. A cache is the color
 * of the layers it serves, hatched. What is left is neutral and named where it is drawn.
 */
const LOOKS: Readonly<Record<MemoryKind, Look>> = {
  experts: solid('var(--chart-1)'),
  attention: solid('var(--chart-2)'),
  ffn: solid('var(--chart-3)'),
  ssm: solid('var(--chart-4)'),
  kv: { color: 'var(--chart-2)', hatched: true },
  state: { color: 'var(--chart-4)', hatched: true },
  norm: solid(NEUTRAL),
  embedding: solid(NEUTRAL),
  'on-demand': solid(NEUTRAL),
  output: solid(NEUTRAL),
};

/** The look of a part: that of its kind, neutral when it holds several. */
export const lookOf = (kinds: readonly MemoryKind[]): Look =>
  kinds.length === 1 && kinds[0] !== undefined ? LOOKS[kinds[0]] : solid(NEUTRAL);

export const backgroundOf = ({ color, hatched }: Look): string =>
  hatched
    ? `repeating-linear-gradient(135deg, ${color} 0 2px, color-mix(in oklch, ${color} 40%, transparent) 2px 4px)`
    : color;

/**
 * What someone types in the search field and `layerRole` does not read as the server does: a name outside of the layers,
 * a cache, the experts without the start of their name.
 */
const NAMES: readonly (readonly [RegExp, readonly MemoryKind[]])[] = [
  [/^output[._]/, ['output']],
  [/^(?:ffn_)?(?:(?:gate|up|down|gate_up)_)?(?:ch)?exps/, ['experts']],
  [/^(?:token_)?embd|^per_layer/, ['embedding', 'on-demand']],
  [/^cache_[kv]/, ['kv']],
  [/^cache_r/, ['state']],
];

/** The kinds a tensor or a cache of this name can have; null for none. */
function kindsNamed(name: string): readonly MemoryKind[] | null {
  const known = NAMES.find(([re]) => re.test(name))?.[1];
  if (known !== undefined) return known;
  const role = layerRole(name);
  // The attention tensors of a recurrent layer are its linear attention.
  if (role === 'attention') return ['attention', 'ssm'];
  return role && [role];
}

export interface Query {
  /** The layer it names, null for any. */
  layer: number | null;
  /** The kinds it names, null for any. */
  kinds: readonly MemoryKind[] | null;
  /** What is left to find in the names of the devices and of the sections. */
  text: string;
}

/** A layer (`12`, `layer 12`, `blk.12`), a kind by its label or by a tensor's name (`attn_q`, `blk.3.ffn_down_exps`), or a text. */
export function parseQuery(raw: string): Query {
  const text = raw.trim().toLowerCase();
  const m = /^(?:layer\s*|blk\.)?(\d+)(?:$|[.\s]+(.*)$)/.exec(text);
  const layer = m?.[1] === undefined ? null : Number(m[1]);
  const rest = m ? (m[2] ?? '') : text;
  if (rest === '') return { layer, kinds: null, text: '' };
  const byLabel = KIND_ORDER.filter((kind) => MEMORY_KIND_LABEL[kind].toLowerCase().includes(rest));
  const kinds = byLabel.length > 0 ? byLabel : kindsNamed(rest);
  return { layer, kinds, text: kinds === null ? rest : '' };
}
