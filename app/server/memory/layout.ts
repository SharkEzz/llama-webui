import { GGMLQuantizationType } from '@huggingface/gguf';
import {
  type BenchParams,
  bufferBytes,
  type CacheKind,
  cacheOf,
  type DryRun,
  GRAPH_NAME_LENGTH,
  HOST_MEMORY,
  hostDevice,
  type LaunchLayout,
  type MemoryDevice,
  type MemoryGroup,
  type MemoryKind,
  type MemoryMap,
  type MemoryStep,
  type MemoryTensor,
  type ModelPlacement,
  paramsFromServerArgs,
  type PlacementBuffer,
} from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, Order, Predicate, String as Str } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { EXPERTS } from '../models/sizes.ts';
import { isInputTensor, kvLayerBytes, onDemandTensors, SERVER_SLOTS, SERVER_UBATCH } from '../tuning/memory.ts';
import { lazyModeOf } from '../tuning/placement.ts';
import { layerOf, weightKind } from './kinds.ts';

/*
 * Which tensor is in which buffer. llama.cpp gives each device a run of consecutive layers and logs the size of each
 * buffer, not the split: the sizes are enough to find it again, whatever memory was free at the launch, once the tensors
 * that do not follow their layer are set apart (`-ot`, `--n-cpu-moe`, what `--fit` moved, the inputs).
 */

/** What the map of a loaded model is made from. */
export interface LayoutInput {
  readonly model: ModelInfo;
  /** The arguments llama-server runs with, without its binary. */
  readonly args: ReadonlyArray<string>;
  /** The real buffers. */
  readonly placement: ModelPlacement;
  readonly launch: LaunchLayout;
  readonly dryRun: Option.Option<DryRun>;
}

/** The map, and every tensor in memory order, with its layer. */
export interface MemoryLayout {
  readonly map: MemoryMap;
  readonly tensors: ReadonlyArray<{ readonly layer: number | null; readonly tensor: MemoryTensor }>;
}

/** A tensor, or what a cache keeps for a layer, before it has a place. */
interface Piece {
  readonly name: string;
  readonly layer: number | null;
  readonly kind: MemoryKind;
  readonly bytes: number;
  readonly dtype: number;
  readonly shape: ReadonlyArray<number>;
  /** The device a rule gives it, none when it follows its layer. */
  readonly fixed: Option.Option<string>;
}

/** The part of a tensor that a device holds: all of it, unless the tensors are split. */
interface Placed {
  readonly piece: Piece;
  readonly device: string;
  readonly bytes: number;
}

/** Tensors start on a multiple of this in a buffer (CUDA's alignment; padding is negligible next to them). */
const ALIGNMENT = 128;
const LAST = Number.MAX_SAFE_INTEGER;

const ownDevice = (device: string): string => (hostDevice(device) ? HOST_MEMORY : device);

/** The value of the last `names` flag of `args` as an integer. */
const intAfter = (args: ReadonlyArray<string>, names: ReadonlyArray<string>): Option.Option<number> =>
  Arr.findLastIndex(args, (arg) => Arr.contains(names, arg)).pipe(
    Option.flatMap((i) => Arr.get(args, i + 1)),
    Option.map(Number),
    Option.filter((n) => Number.isSafeInteger(n) && n > 0),
  );

const has = (args: ReadonlyArray<string>, names: ReadonlyArray<string>): boolean =>
  Arr.some(args, (arg) => Arr.contains(names, arg));

const compile = (pattern: string): Option.Option<RegExp> => {
  try {
    return Option.some(new RegExp(pattern));
  } catch {
    return Option.none();
  }
};

/** The device a tensor is given whatever its layer: the inputs in RAM, then the first rule that matches its name. */
const fixedDevice = (input: LayoutInput, params: BenchParams, rest: ReadonlyArray<string>) => {
  const asked = Arr.flatMap(params.ot ?? [], (rule) => {
    const eq = Option.getOrElse(Str.lastIndexOf('=')(rule), () => -1);
    return eq < 0 ? [] : [{ pattern: Str.slice(0, eq)(rule), device: Str.slice(eq + 1)(rule) }];
  });
  const rules = Arr.flatMap([...asked, ...input.launch.rules], ({ pattern, device }) =>
    Option.match(compile(pattern), { onNone: () => [], onSome: (re) => [{ re, device: ownDevice(device) }] }),
  );
  const moe = has(rest, ['-cmoe', '--cpu-moe']) ? LAST : (params.ncmoe ?? 0);
  const ffn = Option.getOrElse(intAfter(rest, ['-ncffn', '--n-cpu-ffn']), () => 0);
  return (name: string, layer: number | null): Option.Option<string> => {
    const rule = Arr.findFirst(rules, ({ re }) => re.test(name));
    if (Option.isSome(rule)) return Option.some(rule.value.device);
    if (isInputTensor(name)) return Option.some(HOST_MEMORY);
    if (layer === null) return Option.none();
    const experts = EXPERTS.test(name);
    const inRam = experts ? layer < moe : layer < ffn && Str.includes('.ffn_')(name);
    return inRam ? Option.some(HOST_MEMORY) : Option.none();
  };
};

/** Every buffer in RAM as one, then those of the devices, in the order of the split. */
const devicesOf = (input: LayoutInput, params: BenchParams): Array<PlacementBuffer> => {
  const { buffers } = input.placement;
  const sum = (f: (b: PlacementBuffer) => number) =>
    Num.sumAll(Arr.map(buffers, (b) => (hostDevice(b.device) ? f(b) : 0)));
  const moeCacheBytes = sum((b) => b.moeCacheBytes ?? 0);
  const draftBytes = sum((b) => b.draftBytes ?? 0);
  const host: PlacementBuffer = {
    device: HOST_MEMORY,
    busId: null,
    modelBytes: sum((b) => b.modelBytes),
    kvBytes: sum((b) => b.kvBytes),
    computeBytes: sum((b) => b.computeBytes),
    ...(moeCacheBytes > 0 ? { moeCacheBytes } : {}),
    ...(draftBytes > 0 ? { draftBytes } : {}),
  };
  const order = Arr.isReadonlyArrayNonEmpty(input.launch.devices) ? input.launch.devices : (params.dev ?? []);
  const rank = (b: PlacementBuffer) =>
    Option.getOrElse(
      Arr.findFirstIndex(order, (d) => d === b.device),
      () => LAST,
    );
  const cards = Arr.filter(buffers, (b) => !hostDevice(b.device) && bufferBytes(b) > 0);
  return [host, ...Arr.sort(cards, Order.mapInput(Order.Number, rank))];
};

/**
 * The device of each layer from `first` on (the output is the last one): `sizes` fill the `room` of the devices in turn,
 * a layer being in the device that holds its middle.
 */
const layerDevices = (options: {
  readonly sizes: ReadonlyArray<number>;
  readonly first: number;
  readonly room: ReadonlyArray<{ readonly device: string; readonly bytes: number }>;
}): Array<string> => {
  let used = 0;
  let end = 0;
  const ends = Arr.map(options.room, ({ device, bytes }) => {
    end += Math.max(0, bytes);
    return { device, end };
  });
  const last = Option.match(
    Arr.findLast(options.room, ({ bytes }) => bytes > 0),
    { onNone: () => HOST_MEMORY, onSome: ({ device }) => device },
  );
  return Arr.map(options.sizes, (size, layer) => {
    if (layer < options.first) return HOST_MEMORY;
    const middle = used + size / 2;
    used += size;
    return Option.match(
      Arr.findFirst(ends, (d) => middle < d.end),
      { onNone: () => last, onSome: ({ device }) => device },
    );
  });
};

/** The weights on the devices, and the device of each layer. */
interface Weights {
  readonly placed: ReadonlyArray<Placed>;
  readonly layerDevice: ReadonlyArray<string>;
}

/** `pieces` placed so that each buffer is filled; split between the cards in proportion to them with `split`. */
const placeWeights = (options: {
  readonly pieces: ReadonlyArray<Piece>;
  readonly devices: ReadonlyArray<PlacementBuffer>;
  readonly layers: number;
  readonly first: number;
  readonly split: boolean;
}): Weights => {
  const { pieces, layers } = options;
  const cards = Arr.filter(options.devices, (b) => b.device !== HOST_MEMORY);
  const fixed = new Map<string, number>();
  const sizes = Arr.makeBy(layers + 1, () => 0);
  for (const { fixed: device, layer, bytes } of pieces) {
    if (Option.isSome(device)) fixed.set(device.value, (fixed.get(device.value) ?? 0) + bytes);
    else sizes[layer ?? layers] = (sizes[layer ?? layers] ?? 0) + bytes;
  }
  const room = Arr.map(cards, (b) => ({ device: b.device, bytes: b.modelBytes - (fixed.get(b.device) ?? 0) }));
  const layerDevice = layerDevices({ sizes, first: options.first, room });
  const total = Num.sumAll(Arr.map(room, (r) => Math.max(0, r.bytes)));
  const placed = Arr.flatMap(pieces, (piece): Array<Placed> => {
    const device = Option.getOrElse(piece.fixed, () => layerDevice[piece.layer ?? layers] ?? HOST_MEMORY);
    if (!options.split || Option.isSome(piece.fixed) || device === HOST_MEMORY || total === 0)
      return [{ piece, device, bytes: piece.bytes }];
    return Arr.flatMap(room, (r) =>
      r.bytes > 0 ? [{ piece, device: r.device, bytes: (piece.bytes * r.bytes) / total }] : [],
    );
  });
  return { placed, layerDevice };
};

/** Bytes by device of what is placed. */
const totals = (placed: ReadonlyArray<Placed>): ReadonlyMap<string, number> => {
  const out = new Map<string, number>();
  for (const { device, bytes } of placed) out.set(device, (out.get(device) ?? 0) + bytes);
  return out;
};

/** How far the weights are from the buffers of the cards. */
const missed = (weights: Weights, devices: ReadonlyArray<PlacementBuffer>): number => {
  const found = totals(weights.placed);
  return Num.sumAll(
    Arr.map(devices, (b) => (b.device === HOST_MEMORY ? 0 : Math.abs(b.modelBytes - (found.get(b.device) ?? 0)))),
  );
};

/** The layers with a cache: as the dry run lists them, else from the header. */
const cachesOf = ({
  model,
  dryRun,
}: LayoutInput): ReadonlyArray<{ readonly layer: number; readonly kind: CacheKind }> =>
  Option.match(dryRun, {
    onSome: (dry) => dry.caches,
    onNone: () =>
      Arr.map(Arr.range(0, Math.max(0, model.blockCount - model.nextnLayers - 1)), (layer) => ({
        layer,
        kind: model.recurrentLayers[layer] === true ? ('state' as const) : ('kv' as const),
      })),
  });

/** The caches of each device, its real bytes shared between its layers in proportion to what each one needs. */
const cacheGroups = (
  input: LayoutInput,
  params: BenchParams,
  rest: ReadonlyArray<string>,
  layerDevice: ReadonlyArray<string>,
): ((b: PlacementBuffer) => Array<MemoryGroup>) => {
  const { model, args } = input;
  const slots = Option.getOrElse(intAfter(rest, ['-np', '--parallel']), () => SERVER_SLOTS);
  const sizing = {
    ctx: Option.getOrElse(intAfter(args, ['-c', '--ctx-size']), () => model.contextLength),
    kv: { k: params.ctk ?? 'f16', v: params.ctv ?? 'f16' },
    slots,
    ub: Option.getOrElse(intAfter(rest, ['-ub', '--ubatch-size']), () => SERVER_UBATCH),
  } as const;
  const recurrent = Math.max(
    1,
    Arr.countBy(model.recurrentLayers, (flag) => flag),
  );
  const inRam = has(rest, ['-nkvo', '--no-kv-offload']);
  const caches = Arr.map(cachesOf(input), ({ layer, kind }) => ({
    layer,
    kind,
    device: inRam ? HOST_MEMORY : (layerDevice[layer] ?? HOST_MEMORY),
    weight: kind === 'kv' ? kvLayerBytes(model, { ...sizing, layer }) : (model.ssmStateBytesPerSeq * slots) / recurrent,
  }));
  return ({ device, kvBytes }) => {
    const own = Arr.filter(caches, (c) => c.device === device);
    const total = Num.sumAll(Arr.map(own, (c) => c.weight));
    return total === 0 || kvBytes === 0
      ? []
      : Arr.map(own, ({ layer, kind, weight }) => ({ layer, kind, bytes: (kvBytes * weight) / total, tensors: 0 }));
  };
};

/** The tensors of one device by layer and kind, in the order of the first of each. */
const weightGroups = (placed: ReadonlyArray<Placed>, device: string): Array<MemoryGroup> => {
  const groups = new Map<string, { layer: number | null; kind: MemoryKind; bytes: number; tensors: number }>();
  for (const { piece, device: where, bytes } of placed) {
    if (where !== device) continue;
    const key = `${piece.layer} ${piece.kind}`;
    const group = groups.get(key) ?? { layer: piece.layer, kind: piece.kind, bytes: 0, tensors: 0 };
    group.bytes += bytes;
    group.tensors += 1;
    groups.set(key, group);
  }
  return Arr.fromIterable(groups.values());
};

/** The order of a layer without a dry run. */
const COMPUTED_ORDER: ReadonlyArray<MemoryKind> = ['norm', 'attention', 'ssm', 'kv', 'state', 'ffn', 'experts'];

/** The groups a token goes through, in the order of the graph, else of `COMPUTED_ORDER`. */
const stepsOf = (options: {
  readonly input: LayoutInput;
  readonly placed: ReadonlyArray<Placed>;
  readonly devices: ReadonlyArray<MemoryDevice>;
  readonly layers: number;
}): Array<MemoryStep> => {
  const { placed } = options;
  const where = new Map<string, MemoryStep>();
  for (const { buffer, groups } of options.devices)
    for (const { layer, kind } of groups)
      if (!where.has(`${layer} ${kind}`)) where.set(`${layer} ${kind}`, { device: buffer.device, layer, kind });
  const held = (layer: number | null, kind: MemoryKind) => Option.fromUndefinedOr(where.get(`${layer} ${kind}`));
  const byName = new Map<string, Placed>();
  for (const p of placed) {
    const cut = Str.slice(0, GRAPH_NAME_LENGTH)(p.piece.name);
    // The first tensor of a name: a tied output comes after the embeddings it repeats.
    if (!byName.has(cut)) byName.set(cut, p);
  }
  const tied = Arr.findFirst(placed, ({ piece }) => piece.kind === 'output' && isInputTensor(piece.name));
  let inLayers = false;
  const step = (source: string): Option.Option<MemoryStep> => {
    const cache = Option.fromNullishOr(cacheOf(source));
    if (Option.isSome(cache)) return held(cache.value.layer, cache.value.kind);
    const found = Option.fromUndefinedOr(byName.get(source));
    if (Option.exists(found, ({ piece }) => piece.layer !== null)) inLayers = true;
    const used = inLayers && isInputTensor(source) && Option.isSome(tied) ? tied : found;
    return Option.map(used, ({ piece, device }) => ({ device, layer: piece.layer, kind: piece.kind }));
  };
  const steps = Option.match(options.input.dryRun, {
    onSome: (dry) => Arr.flatMap(dry.uses, (source) => Option.toArray(step(source))),
    onNone: () =>
      Arr.flatMap(
        [
          held(null, 'on-demand'),
          held(null, 'embedding'),
          ...Arr.flatMap(Arr.range(0, Math.max(0, options.layers - 1)), (layer) =>
            Arr.map(COMPUTED_ORDER, (kind) => held(layer, kind)),
          ),
          held(null, 'output'),
        ],
        Option.toArray,
      ),
  });
  return Arr.dedupeAdjacentWith(steps, (a, b) => a.device === b.device && a.layer === b.layer && a.kind === b.kind);
};

/** The tensors in the order they were created, each at its place in the buffer of its device. */
const tensorsOf = (placed: ReadonlyArray<Placed>): MemoryLayout['tensors'] => {
  const ends = new Map<string, number>();
  return Arr.map(placed, ({ piece, device, bytes }) => {
    const offset = Math.ceil((ends.get(device) ?? 0) / ALIGNMENT) * ALIGNMENT;
    ends.set(device, offset + bytes);
    const { name, kind, shape, layer, dtype } = piece;
    const type = GGMLQuantizationType[dtype] ?? `type ${dtype}`;
    return { layer, tensor: { name, kind, type, shape, device, bytes, offset } };
  });
};

/** The memory map of a loaded model; none when its placement has no size to check it against. */
export const memoryLayout = (input: LayoutInput): Option.Option<MemoryLayout> => {
  const { model, args, placement } = input;
  const { params, rest } = paramsFromServerArgs(args);
  const devices = devicesOf(input, params);
  if (Arr.every(devices, (b) => b.modelBytes === 0)) return Option.none();
  const split = params.sm === 'tensor' || params.sm === 'row' || Arr.some(devices, (b) => b.estimated === true);
  const layers = model.blockCount;
  const offloaded = Option.match(Option.fromNullishOr(placement.layers), {
    onSome: (l) => l.offloaded,
    onNone: () => (Predicate.isNumber(params.ngl) ? params.ngl : layers + 1),
  });
  const first = Math.max(0, layers + 1 - offloaded);

  const fixed = fixedDevice(input, params, rest);
  const onDemand = new Set(
    Arr.map(
      onDemandTensors(
        model,
        Option.getOrElse(lazyModeOf(args), () => 'auto' as const),
      ),
      (t) => t.name,
    ),
  );
  const created = new Map(
    Arr.map(
      Option.match(input.dryRun, { onNone: () => [], onSome: (dry) => dry.tensors }),
      (name, i) => [name, i] as const,
    ),
  );
  const pieces = Arr.sort(
    Arr.map(model.tensors, ({ name, bytes, dtype, shape }): Piece => {
      const layer = layerOf(name);
      const kind = onDemand.has(name) ? 'on-demand' : weightKind({ model, name });
      return { name, layer, kind, bytes, dtype, shape, fixed: fixed(name, layer) };
    }),
    Order.mapInput(Order.Number, (p: Piece) => created.get(p.name) ?? LAST),
  );
  // Without an output of its own, a model computes its logits with the token embeddings: the card gets a copy.
  const tied = Arr.some(pieces, (p) => p.name === 'output.weight')
    ? []
    : Arr.flatMap(pieces, (p) =>
        p.name === 'token_embd.weight' && first <= layers
          ? [{ ...p, kind: 'output' as const, fixed: Option.none<string>() }]
          : [],
      );
  const all = [...pieces, ...tied];
  // An MTP head is loaded only with its speculative type, which the dry run does not know: the buffers tell, unless
  // their own sizes are estimates.
  const heads = layers - model.nextnLayers;
  const unused = new Set(Option.match(input.dryRun, { onNone: () => [], onSome: (dry) => dry.unused }));
  const isUnused = (p: Piece) =>
    unused.has(p.name) || (Option.isNone(input.dryRun) && p.layer !== null && p.layer >= heads);
  const inUse = Arr.filter(all, (p) => !isUnused(p));
  const place = (candidate: ReadonlyArray<Piece>) => placeWeights({ pieces: candidate, devices, layers, first, split });
  const usual = place(inUse);
  const whole = split || inUse.length === all.length ? usual : place(all);
  const weights = missed(whole, devices) < missed(usual, devices) ? whole : usual;

  const found = totals(weights.placed);
  const caches = cacheGroups(input, params, rest, weights.layerDevice);
  const memory = Arr.map(devices, (buffer): MemoryDevice => ({
    buffer,
    groups: [...weightGroups(weights.placed, buffer.device), ...caches(buffer)],
    gapBytes: buffer.modelBytes - (found.get(buffer.device) ?? 0),
  }));
  return Option.some({
    map: {
      model: model.name,
      layers: weights === usual ? heads : layers,
      source: Option.isSome(input.dryRun) ? 'dry-run' : 'computed',
      estimated: split,
      devices: memory,
      steps: stepsOf({ input, placed: weights.placed, devices: memory, layers }),
    },
    tensors: tensorsOf(weights.placed),
  });
};
