import { HOST_MEMORY, MEMORY_KIND_LABEL, type MemoryMap } from '@llama-webui/shared';
import { plural } from '@/lib/format';
import { type Block, layerRange, SECTION_LABEL, type Section, totalsOf } from './layout';

/** What the panel shows: a layer (null: outside of them) among those of a block, or a section without groups. */
export type Selection =
  | { kind: 'layer'; layer: number | null; among: number[] }
  | { kind: 'section'; section: Section; device: string };

export const deviceName = (device: string): string => (device === HOST_MEMORY ? 'System memory (RAM)' : device);

export const layerTitle = (layer: number | null): string => (layer === null ? 'Outside the layers' : `Layer ${layer}`);

/** The name of a block: its layers, what it is outside of them, or its section. */
export function blockTitle({ layers, groups, section }: Block): string {
  if (layers.length > 0) {
    const name = `${plural(new Set(layers).size, 'Layer')} ${layerRange(layers)}`;
    return section === 'cache' ? `${name}, cache` : name;
  }
  if (groups.length > 0) return [...new Set(groups.map((g) => MEMORY_KIND_LABEL[g.kind]))].join(', ');
  return SECTION_LABEL[section];
}

/** The selection a click on `block` makes; the layer already open stays when the block holds it. */
export function selectionOf(block: Block, current: Selection | null): Selection {
  if (block.groups.length === 0) return { kind: 'section', section: block.section, device: block.device };
  const among = [...new Set(block.layers)].toSorted((a, b) => a - b);
  const open = current?.kind === 'layer' ? current.layer : null;
  const layer = open !== null && among.includes(open) ? open : (among[0] ?? null);
  return { kind: 'layer', layer, among };
}

/** Whether `selection` is about `block`. */
export function isSelected(block: Block, selection: Selection | null): boolean {
  if (selection === null) return false;
  if (selection.kind === 'section') return block.section === selection.section && block.device === selection.device;
  if (block.groups.length === 0) return false;
  return selection.layer === null ? block.layers.length === 0 : block.layers.includes(selection.layer);
}

/** `selection` in a map that replaced the one it was made on: null when what it shows is gone. */
export function selectionIn(map: MemoryMap, selection: Selection | null): Selection | null {
  if (selection === null) return null;
  if (selection.kind === 'section') {
    const { section } = selection;
    const device = map.devices.find((d) => d.buffer.device === selection.device);
    if (!device) return null;
    const totals: Partial<Record<Section, number>> = totalsOf(device);
    return section === 'rest' || (totals[section] ?? 0) > 0 ? selection : null;
  }
  const layers = new Set(map.devices.flatMap((d) => d.groups.map((g) => g.layer)));
  if (!layers.has(selection.layer)) return null;
  const among = selection.among.filter((layer) => layers.has(layer));
  return among.length === selection.among.length ? selection : { ...selection, among };
}

/** What a section without groups is. */
export const SECTION_TEXT: Readonly<Partial<Record<Section, string>>> = {
  compute:
    'Working memory for the intermediate results of the graph, reserved when the model loads. llama-server only gives its total.',
  moe: 'Experts kept in RAM that llama-server caches on this card (--moe-cache-mib).',
  draft:
    'The draft model of speculative decoding, whole: weights, cache and compute buffers. Its tensors are not mapped.',
  gap: 'Part of the weights buffer that no tensor explains: what --fit, --moe-cache-fit or an environment variable moved on a server started by hand, or a split that cannot be read back.',
  rest: 'What the card has free, or holds for something else than the buffers of this model.',
};
