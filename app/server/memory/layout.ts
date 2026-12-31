import {
  EXPERT_TENSORS,
  type BenchParams,
  bufferBytes,
  type CacheKind,
  cacheOf,
  ctxFromArgs,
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
  type TensorRule,
} from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, Order, Predicate, String as Str } from 'effect';
import { tensorTypeName } from '../models/ggml.ts';
import type { ModelInfo } from '../models/gguf.ts';
import {
  holdsKv,
  isInputTensor,
  kvLayerBytes,
  onDemandTensors,
  SERVER_SLOTS,
  SERVER_UBATCH,
} from '../tuning/memory.ts';
import { lazyModeOf } from '../tuning/placement.ts';
import { isWithFirstLayer, layerOf, weightKind } from './kinds.ts';
import { type TensorSplit, tensorSplit } from './tensorSplit.ts';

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
  /** The layer whose device it follows; none for the output's. */
  readonly follows: Option.Option<number>;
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
const EMBEDDINGS = 'token_embd.weight';
const LAST = Number.MAX_SAFE_INTEGER;
/** What `--n-cpu-ffn` keeps in RAM (`LLM_FFN_DENSE_REGEX`). */
export const DENSE_FFN = /\.ffn_(?:up|down|gate)\./;
const KV_ON_CARDS = ['-kvo', '--kv-offload'];
const KV_IN_RAM = ['-nkvo', '--no-kv-offload'];

const ownDevice = (device: string): string => (hostDevice(device) ? HOST_MEMORY : device);

/** Each argument as a flag with its value: what follows its `=`, else the next argument. */
const flagsOf = (args: ReadonlyArray<string>): ReadonlyArray<{ readonly flag: string; readonly value: string }> =>
  Arr.map(args, (arg, i) =>
    Option.match(Str.startsWith('-')(arg) ? Str.indexOf('=')(arg) : Option.none(), {
      onNone: () => ({ flag: arg, value: args[i + 1] ?? '' }),
      onSome: (eq) => ({ flag: Str.slice(0, eq)(arg), value: Str.slice(eq + 1)(arg) }),
    }),
  );

const intOf = (value: string): Option.Option<number> =>
  Option.filter(Option.some(Number(value)), (n) => Number.isSafeInteger(n) && n > 0);

/** The value of the last `names` flag of `args` as an integer. */
const intAfter = (args: ReadonlyArray<string>, names: ReadonlyArray<string>): Option.Option<number> =>
  Arr.findLast(flagsOf(args), ({ flag }) => Arr.contains(names, flag)).pipe(
    Option.flatMap(({ value }) => intOf(value)),
  );

/** Whether the caches stay in RAM: the last of the flags that say it. */
const cachesInRam = (args: ReadonlyArray<string>): boolean =>
  Option.exists(
    Arr.findLast(args, (arg) => Arr.contains([...KV_ON_CARDS, ...KV_IN_RAM], arg)),
    (arg) => Arr.contains(KV_IN_RAM, arg),
  );

const compile = (pattern: string): Option.Option<RegExp> => {
  try {
    return Option.some(new RegExp(pattern));
  } catch {
    return Option.none();
  }
};

/** The tensors a rule matches are on its device, whatever their layer. */
interface Rule {
  readonly matches: (name: string, layer: number | null) => boolean;
  readonly device: string;
}

const ruleOf = ({ pattern, device }: TensorRule): Array<Rule> =>
  Option.match(compile(pattern), {
    onNone: () => [],
    onSome: (re) => [{ matches: (name) => re.test(name), device: ownDevice(device) }],
  });

/** `names` of the first `count` layers in RAM. */
const firstInRam = (count: string, names: RegExp): Array<Rule> =>
  Option.match(intOf(count), {
    onNone: () => [],
    onSome: (n) => [{ matches: (name, layer) => layer !== null && layer < n && names.test(name), device: HOST_MEMORY }],
  });

/**
 * The rules of the arguments, then what `--fit` moved. llama.cpp keeps `-ot`, `--cpu-moe`, `--n-cpu-moe` and
 * `--n-cpu-ffn` in one list, in the order they are given, a repeated flag beside the first: the first that matches wins.
 */
const rulesOf = ({ args, launch }: LayoutInput): ReadonlyArray<Rule> => [
  ...Arr.flatMap(flagsOf(args), ({ flag, value }): Array<Rule> => {
    if (Arr.contains(['-ot', '--override-tensor'], flag))
      return Arr.flatMap(Str.split(value, ','), (rule) =>
        Option.match(Str.lastIndexOf('=')(rule), {
          onNone: () => [],
          onSome: (eq) => ruleOf({ pattern: Str.slice(0, eq)(rule), device: Str.slice(eq + 1)(rule) }),
        }),
      );
    if (Arr.contains(['-cmoe', '--cpu-moe'], flag))
      return [{ matches: (name) => EXPERT_TENSORS.test(name), device: HOST_MEMORY }];
    if (Arr.contains(['-ncmoe', '--n-cpu-moe'], flag)) return firstInRam(value, EXPERT_TENSORS);
    return Arr.contains(['-ncffn', '--n-cpu-ffn'], flag) ? firstInRam(value, DENSE_FFN) : [];
  }),
  ...Arr.flatMap(launch.rules, ruleOf),
];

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

/** The part of each card in a tensor split between them, from the room their buffers have for it. */
type PartsOf = (piece: Piece, room: ReadonlyArray<number>) => ReadonlyArray<number>;

const sharesOf = (room: ReadonlyArray<number>): ReadonlyArray<number> => {
  const total = Num.sumAll(Arr.map(room, (bytes) => Math.max(0, bytes)));
  return Arr.map(room, (bytes) => Option.getOrElse(Num.divide(Math.max(0, bytes), total), () => 0));
};

/** `-sm row`: in proportion to the buffers, as the log does not say on how many rows each tensor is cut. */
const byRoom: PartsOf = (_, room) => sharesOf(room);

/** `pieces` placed so that each buffer is filled; with `split`, those on the cards are split between them. */
const placeWeights = (options: {
  readonly pieces: ReadonlyArray<Piece>;
  readonly devices: ReadonlyArray<PlacementBuffer>;
  readonly layers: number;
  readonly first: number;
  readonly split: Option.Option<PartsOf>;
}): Weights => {
  const { pieces, layers } = options;
  const cards = Arr.filter(options.devices, (b) => b.device !== HOST_MEMORY);
  const fixed = new Map<string, number>();
  const sizes = Arr.makeBy(layers + 1, () => 0);
  for (const { fixed: device, follows, bytes } of pieces) {
    const slot = Option.getOrElse(follows, () => layers);
    if (Option.isSome(device)) fixed.set(device.value, (fixed.get(device.value) ?? 0) + bytes);
    else sizes[slot] = (sizes[slot] ?? 0) + bytes;
  }
  const room = Arr.map(cards, (b) => ({ device: b.device, bytes: b.modelBytes - (fixed.get(b.device) ?? 0) }));
  const layerDevice = layerDevices({ sizes, first: options.first, room });
  const placed = Arr.flatMap(pieces, (piece): Array<Placed> => {
    const device = Option.getOrElse(
      piece.fixed,
      () => layerDevice[Option.getOrElse(piece.follows, () => layers)] ?? HOST_MEMORY,
    );
    if (Option.isNone(options.split) || Option.isSome(piece.fixed) || device === HOST_MEMORY)
      return [{ piece, device, bytes: piece.bytes }];
    const parts = options.split.value(
      piece,
      Arr.map(room, (r) => r.bytes),
    );
    return Arr.flatMap(room, (r, i) => {
      const bytes = piece.bytes * (parts[i] ?? 0);
      return bytes > 0 ? [{ piece, device: r.device, bytes }] : [];
    });
  });
  return { placed, layerDevice };
};

/** Bytes by device of what is placed. */
const totals = (placed: ReadonlyArray<Placed>): ReadonlyMap<string, number> => {
  const out = new Map<string, number>();
  for (const { device, bytes } of placed) out.set(device, (out.get(device) ?? 0) + bytes);
  return out;
};

/** How far the weights are from `buffers`. */
const missed = (weights: Weights, buffers: ReadonlyArray<PlacementBuffer>): number => {
  const found = totals(weights.placed);
  return Num.sumAll(Arr.map(buffers, (b) => Math.abs(b.modelBytes - (found.get(b.device) ?? 0))));
};

/** `pieces` with a copy of `embeddings` as the output, created with the outputs, before the layers. */
const withCopy = (options: {
  readonly pieces: ReadonlyArray<Piece>;
  readonly embeddings: Piece;
  readonly fixed: Option.Option<string>;
}): ReadonlyArray<Piece> => {
  const { pieces, embeddings, fixed } = options;
  const layer = Option.getOrElse(
    Arr.findFirstIndex(pieces, (p) => p.layer !== null),
    () => pieces.length,
  );
  const at = Math.max(pieces.indexOf(embeddings) + 1, layer);
  return [...Arr.take(pieces, at), { ...embeddings, kind: 'output', fixed }, ...Arr.drop(pieces, at)];
};

interface Cache {
  readonly layer: number;
  readonly kind: CacheKind;
}

/**
 * The layers with a cache: as the dry run lists them, else from the header. With `withHead`, those of the MTP head too:
 * its context has a KV cache of its own, of the same size as the model's, which the dry run does not open.
 */
const cachesOf = ({
  input: { model, dryRun },
  withHead,
}: {
  readonly input: LayoutInput;
  readonly withHead: boolean;
}): ReadonlyArray<Cache> => {
  const layers = Arr.map(model.recurrentLayers, (recurrent, layer) => ({ layer, recurrent }));
  const own = Option.match(dryRun, {
    onSome: (dry) => dry.caches,
    onNone: () =>
      Arr.flatMap(layers, ({ layer, recurrent }): Array<Cache> =>
        recurrent ? [{ layer, kind: 'state' }] : holdsKv(model, layer) ? [{ layer, kind: 'kv' }] : [],
      ),
  });
  const head = Arr.filter(layers, ({ layer }) => withHead && layer >= model.blockCount - model.nextnLayers);
  return [...own, ...Arr.map(head, ({ layer }) => ({ layer, kind: 'kv' as const }))];
};

/** A cache, or the part of it that a device holds, with what it needs next to the others. */
interface CachePart extends Cache {
  readonly weight: number;
}

/**
 * The caches on each device. A cache is on the device of its layer, with `-sm row` too (llama.cpp only splits the
 * weights); with `-sm tensor` it is split between `cards`, like the heads that read it.
 */
const cachesOn = (options: {
  readonly input: LayoutInput;
  readonly params: BenchParams;
  readonly rest: ReadonlyArray<string>;
  readonly layerDevice: ReadonlyArray<string>;
  readonly cards: ReadonlyArray<string>;
  readonly split: Option.Option<TensorSplit>;
  /** The MTP head is loaded. */
  readonly withHead: boolean;
}): ((device: string) => ReadonlyArray<CachePart>) => {
  const { input, params, rest, layerDevice, cards, split, withHead } = options;
  const { model, args, launch } = input;
  // `kvLayerBytes` counts no cache for an MTP head: `cachesOf` says which layers have one.
  const sized = { ...model, nextnLayers: 0 };
  const slots = Option.getOrElse(intAfter(rest, ['-np', '--parallel']), () => SERVER_SLOTS);
  const sizing = {
    // What it opened: without a -c, `--fit` may have lowered it.
    ctx: launch.ctx ?? ctxFromArgs(args) ?? model.contextLength,
    kv: { k: params.ctk ?? 'f16', v: params.ctv ?? 'f16' },
    slots,
    ub: params.ub ?? SERVER_UBATCH,
    swaFull: Arr.contains(rest, '--swa-full'),
  } as const;
  const recurrent = Math.max(
    1,
    Arr.countBy(model.recurrentLayers, (flag) => flag),
  );
  const inRam = cachesInRam(rest);
  const caches = Arr.map(cachesOf({ input, withHead }), ({ layer, kind }) => ({
    layer,
    kind,
    device: inRam ? HOST_MEMORY : (layerDevice[layer] ?? HOST_MEMORY),
    weight: kind === 'kv' ? kvLayerBytes(sized, { ...sizing, layer }) : (model.ssmStateBytesPerSeq * slots) / recurrent,
  }));
  return (device) =>
    Arr.flatMap(caches, ({ layer, kind, device: own, weight }) => {
      if (Option.isNone(split) || own === HOST_MEMORY) return own === device ? [{ layer, kind, weight }] : [];
      const card = cards.indexOf(device);
      const part = (kind === 'kv' ? split.value.cache(layer) : split.value.shares)[card] ?? 0;
      return part > 0 ? [{ layer, kind, weight: weight * part }] : [];
    });
};

/** The real bytes of the caches of a device, shared between its layers in proportion to what each one needs. */
const cacheGroups = (caches: ReadonlyArray<CachePart>, kvBytes: number): Array<MemoryGroup> => {
  const total = Num.sumAll(Arr.map(caches, (c) => c.weight));
  return total === 0 || kvBytes === 0
    ? []
    : Arr.map(caches, ({ layer, kind, weight }) => ({ layer, kind, bytes: (kvBytes * weight) / total, tensors: 0 }));
};

const largestOf = <A>(items: ReadonlyArray<A>, of: (item: A) => number): number =>
  Arr.reduce(items, 0, (n, item) => Math.max(n, of(item)));

/** How much larger the largest weights' buffer of `cards` is than the largest part `found` for one of them. */
const largestGap = (cards: ReadonlyArray<PlacementBuffer>, found: ReadonlyMap<string, number>): number =>
  largestOf(cards, (b) => b.modelBytes) - largestOf(cards, (b) => found.get(b.device) ?? 0);

/**
 * With `-sm tensor`, llama-server only logs the size of the largest part, and the placement gives the other cards their
 * share of it. They hold more than that, as some tensors are whole on every card: their size is what is found for them,
 * off by as much as on the card with the largest part.
 */
const resized = (options: {
  readonly devices: ReadonlyArray<PlacementBuffer>;
  readonly found: ReadonlyMap<string, number>;
  readonly caches: (device: string) => ReadonlyArray<CachePart>;
}): ReadonlyArray<PlacementBuffer> => {
  const { devices, found, caches } = options;
  const cards = Arr.filter(devices, (b) => b.estimated === true);
  const gap = largestGap(cards, found);
  const kvBytes = largestOf(cards, (b) => b.kvBytes);
  const needOf = ({ device }: PlacementBuffer) => Num.sumAll(Arr.map(caches(device), (c) => c.weight));
  const most = largestOf(cards, needOf);
  return Arr.map(devices, (b) =>
    b.estimated === true
      ? {
          ...b,
          modelBytes: Math.max(0, (found.get(b.device) ?? 0) + gap),
          kvBytes: Option.getOrElse(Num.divide(kvBytes * needOf(b), most), () => b.kvBytes),
        }
      : b,
  );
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

/** What a token goes through at once: a group, on each device that holds a part of what is read. */
interface Stop {
  readonly layer: number | null;
  readonly kind: MemoryKind;
  readonly devices: ReadonlyArray<string>;
}

const isSameStop = (a: Stop, b: Stop): boolean =>
  a.layer === b.layer &&
  a.kind === b.kind &&
  a.devices.length === b.devices.length &&
  Arr.every(a.devices, (device, i) => device === b.devices[i]);

/** The groups a token goes through, in the order of the graph, else of `COMPUTED_ORDER`. */
const stepsOf = (options: {
  readonly input: LayoutInput;
  readonly placed: ReadonlyArray<Placed>;
  readonly devices: ReadonlyArray<MemoryDevice>;
  readonly layers: number;
}): Array<MemoryStep> => {
  const { placed } = options;
  const where = new Map<string, Array<string>>();
  for (const { buffer, groups } of options.devices)
    for (const { layer, kind } of groups) {
      const key = `${layer} ${kind}`;
      where.set(key, [...(where.get(key) ?? []), buffer.device]);
    }
  const held = (layer: number | null, kind: MemoryKind): Option.Option<Stop> =>
    Option.map(Option.fromUndefinedOr(where.get(`${layer} ${kind}`)), (devices) => ({ layer, kind, devices }));
  // The parts of the first tensor of a name: a tied output comes after the embeddings it repeats.
  const byName = new Map<string, Array<Placed>>();
  for (const p of placed) {
    const cut = Str.slice(0, GRAPH_NAME_LENGTH)(p.piece.name);
    const parts = byName.get(cut);
    if (parts === undefined) byName.set(cut, [p]);
    else if (parts[0]?.piece === p.piece) parts.push(p);
  }
  const tied = Arr.filter(placed, ({ piece }) => piece.kind === 'output' && isInputTensor(piece.name));
  let inLayers = false;
  const stop = (source: string): Option.Option<Stop> => {
    const cache = Option.fromNullishOr(cacheOf(source));
    if (Option.isSome(cache)) return held(cache.value.layer, cache.value.kind);
    const found = byName.get(source) ?? [];
    if (Arr.some(found, ({ piece }) => piece.layer !== null)) inLayers = true;
    const used = inLayers && isInputTensor(source) && Arr.isReadonlyArrayNonEmpty(tied) ? tied : found;
    return Option.map(Arr.head(used), ({ piece }) => ({
      layer: piece.layer,
      kind: piece.kind,
      devices: Arr.map(used, ({ device }) => device),
    }));
  };
  const stops = Option.match(options.input.dryRun, {
    onSome: (dry) => Arr.flatMap(dry.uses, (source) => Option.toArray(stop(source))),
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
  const passed = Arr.dedupeAdjacentWith(stops, (a, b) => isSameStop(a, b));
  return Arr.flatMap(passed, ({ layer, kind, devices }) => Arr.map(devices, (device) => ({ device, layer, kind })));
};

/** The tensors in the order they were created, each at its place in the buffer of its device. */
const tensorsOf = (placed: ReadonlyArray<Placed>): MemoryLayout['tensors'] => {
  const ends = new Map<string, number>();
  return Arr.map(placed, ({ piece, device, bytes }) => {
    const offset = Math.ceil((ends.get(device) ?? 0) / ALIGNMENT) * ALIGNMENT;
    ends.set(device, offset + bytes);
    const { name, kind, shape, layer, dtype } = piece;
    const type = tensorTypeName(dtype) ?? `type ${dtype}`;
    return { layer, tensor: { name, kind, type, shape, device, bytes, offset } };
  });
};

/** The memory map of a loaded model; none when its placement has no size to check it against. */
export const memoryLayout = (input: LayoutInput): Option.Option<MemoryLayout> => {
  const { model, args, placement } = input;
  const { params, rest } = paramsFromServerArgs(args);
  const devices = devicesOf(input, params);
  if (Arr.every(devices, (b) => b.modelBytes === 0)) return Option.none();
  const layers = model.blockCount;
  const offloaded = Option.match(Option.fromNullishOr(placement.layers), {
    onSome: (l) => l.offloaded,
    onNone: () => (Predicate.isNumber(params.ngl) ? params.ngl : layers + 1),
  });
  const first = Math.max(0, layers + 1 - offloaded);

  const rules = rulesOf(input);
  const ruled = (name: string, layer: number | null): Option.Option<string> =>
    Option.map(
      Arr.findFirst(rules, (rule) => rule.matches(name, layer)),
      ({ device }) => device,
    );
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
      // An input is in RAM unless a rule moves it; none moves a tensor read on demand.
      const inRam = isInputTensor(name) ? Option.some(HOST_MEMORY) : Option.none<string>();
      const fixed = kind === 'on-demand' ? inRam : Option.orElse(ruled(name, layer), () => inRam);
      const follows = isWithFirstLayer(name) ? Option.some(0) : Option.fromNullOr(layer);
      return { name, layer, kind, bytes, dtype, shape, follows, fixed };
    }),
    Order.mapInput(Order.Number, (p: Piece) => created.get(p.name) ?? LAST),
  );
  const ram = Arr.filter(devices, (b) => b.device === HOST_MEMORY);
  const cards = Arr.filter(devices, (b) => b.device !== HOST_MEMORY);
  const inTensors =
    params.sm === 'tensor' || Arr.some(cards, (b) => b.estimated === true)
      ? Option.some(tensorSplit({ model, shares: sharesOf(Arr.map(cards, (b) => b.modelBytes)) }))
      : Option.none<TensorSplit>();
  const split = inTensors.pipe(
    Option.map(
      ({ tensor }): PartsOf =>
        (piece) =>
          tensor(piece, piece.layer),
    ),
    Option.orElse(() => (params.sm === 'row' ? Option.some(byRoom) : Option.none<PartsOf>())),
  );
  // Without an output of its own, a model computes its logits with the token embeddings: the card gets a copy, unless a
  // rule on their name, which holds for both, places them.
  const tied = Arr.some(pieces, (p) => p.name === 'output.weight')
    ? Option.none<Piece>()
    : Arr.findFirst(pieces, (p) => p.name === EMBEDDINGS);
  const rule = ruled(EMBEDDINGS, null);
  const copyOnCard = Option.isNone(rule) && first <= layers && Arr.some(cards, (b) => b.modelBytes > 0);
  const all = Option.match(copyOnCard ? tied : Option.none(), {
    onNone: () => pieces,
    onSome: (embeddings) => withCopy({ pieces, embeddings, fixed: Option.none() }),
  });
  // An MTP head is loaded only with its speculative type, which the dry run does not know: the buffers tell, unless
  // the weights are placed from the buffers themselves (`-sm row`).
  const heads = layers - model.nextnLayers;
  const unused = new Set(Option.match(input.dryRun, { onNone: () => [], onSome: (dry) => dry.unused }));
  const isUnused = (p: Piece) =>
    unused.has(p.name) || (Option.isNone(input.dryRun) && p.layer !== null && p.layer >= heads);
  const inUse = Arr.filter(all, (p) => !isUnused(p));
  const place = (candidate: ReadonlyArray<Piece>) => placeWeights({ pieces: candidate, devices, layers, first, split });
  const usual = place(inUse);
  const isByRoom = Option.isSome(split) && Option.isNone(inTensors);
  const whole = isByRoom || inUse.length === all.length ? usual : place(all);
  // With `-sm tensor`, only the size of the largest part is known.
  const off = (weights: Weights) =>
    Option.isSome(inTensors) ? Math.abs(largestGap(cards, totals(weights.placed))) : missed(weights, cards);
  const withHead = off(whole) < off(usual);
  const single = withHead ? whole : usual;
  // In RAM, both uses share one tensor unless llama.cpp computes the output from a repacked one (`CPU_REPACK`), which
  // depends on the processor, the type of the tensor and the build: the buffers tell.
  const copyInRam = !copyOnCard && Option.getOrElse(rule, () => HOST_MEMORY) === HOST_MEMORY;
  const twice = Option.match(copyInRam ? tied : Option.none(), {
    onNone: () => single,
    onSome: (embeddings) =>
      place(withCopy({ pieces: withHead ? all : inUse, embeddings, fixed: Option.some(HOST_MEMORY) })),
  });
  const weights = missed(twice, ram) < missed(single, ram) ? twice : single;

  const found = totals(weights.placed);
  const caches = cachesOn({
    input,
    params,
    rest,
    layerDevice: weights.layerDevice,
    cards: Arr.map(cards, (b) => b.device),
    split: inTensors,
    withHead,
  });
  const memory = Arr.map(resized({ devices, found, caches }), (buffer): MemoryDevice => ({
    buffer,
    groups: [...weightGroups(weights.placed, buffer.device), ...cacheGroups(caches(buffer.device), buffer.kvBytes)],
    gapBytes: buffer.modelBytes - (found.get(buffer.device) ?? 0),
  }));
  return Option.some({
    map: {
      model: model.name,
      layers: withHead ? layers : heads,
      source: Option.isSome(input.dryRun) ? 'dry-run' : 'computed',
      estimated: Option.isSome(split),
      devices: memory,
      steps: stepsOf({ input, placed: weights.placed, devices: memory, layers }),
    },
    tensors: tensorsOf(weights.placed),
  });
};
