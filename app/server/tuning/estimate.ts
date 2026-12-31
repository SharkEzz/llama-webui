import {
  EXPERT_TENSORS,
  type BenchDevice,
  type BenchParams,
  type CacheType,
  type Estimate,
  type Fit,
  flagNameOf,
  fmtBytes,
  GiB,
  gpuDevices,
  MiB,
  MOE_CACHE_ARGS,
  moeCacheParams,
  type PresetId,
  presetOf,
  type Recommendation,
  serverArgs,
  type TuningHardware,
} from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, Predicate, String as Str } from 'effect';
import type { ModelInfo, TensorInfo } from '../models/gguf.ts';
import {
  budgetBytes,
  cardComputeBytes,
  type KvTypes,
  PIPELINE_COPIES,
  recurrentBytes,
  SERVER_SLOTS,
} from './memory.ts';
import { computeSizing, fitOf, measurePlacement, type PlacementInput, type PlacementMeasure } from './placement.ts';

export interface EstimateInput {
  readonly model: ModelInfo;
  readonly hw: TuningHardware;
  readonly preset: PresetId;
  readonly mmprojBytes: number;
  /** The draft model's file, on the first card (its own KV cache is not modelled). */
  readonly draftBytes: number;
  /** Values pinned by the user: the search finds the best placement under these constraints. */
  readonly pinned?: BenchParams | undefined;
  /**
   * Whether the experts left in RAM go behind the MoE cache of llama-server. By default, only when it can lock them all in
   * RAM: read from the model file instead, they made it slower than `-ncmoe` (b13840, #213).
   */
  readonly moeCache?: boolean | undefined;
  /** The build has `--moe-cache-fit`; without it, there is no choice to give. */
  readonly hasMoeCache?: boolean | undefined;
  /** Pinned context (0 counts as none). */
  readonly ctx?: number | undefined;
}

type Kv = 'f16' | 'q8_0' | 'f8_e4m3';
const CTX_STEP = 4096;
const TS_UNIT = 256 * MiB;
const DEFAULT_BATCH = 2048;
/** The RAM llama-server leaves free before it pins the experts. */
const PINNED_RESERVE = 4 * GiB;

interface Tried {
  readonly params: BenchParams;
  readonly ctx: number;
  readonly kv: Kv;
  readonly ub: number;
  readonly fit: Fit;
  readonly m: PlacementMeasure;
}

/** A placement family over a set of cards: yields flags for (ctx, kv, ub), or none if nothing fits. */
interface Kind {
  readonly name: 'gpu' | 'moe-cpu' | 'partial' | 'cpu';
  readonly cards: ReadonlyArray<BenchDevice>;
}

/** “experts of the first layer”, “experts of the first 8 layers”. */
const firstLayers = (n: number): string =>
  n === 1 ? 'experts of the first layer' : `experts of the first ${n} layers`;

/** Cache types llama.cpp does not count as quantized: a V cache of these types works without flash attention. */
const FLOAT_KV: ReadonlySet<CacheType> = new Set<CacheType>(['f32', 'f16', 'bf16', 'f8_e4m3']);

/** The backends that implement an f8_e4m3 KV cache (CUDA and the CPU; Vulkan does not). */
const fp8Backend = (d: BenchDevice): boolean => d.backend === 'CUDA';

/** The K and V cache types the flags give llama.cpp (-ctv defaults to f16, not to -ctk). */
export const cacheOf = (p: BenchParams): KvTypes => ({ k: p.ctk ?? 'f16', v: p.ctv ?? 'f16' });

/** A count that the legacy estimator read as set only when it is not 0. */
/** Locks the weights in RAM, still memory-mapped: what `--mlock` did before llama.cpp replaced it by `--load-mode`. */
export const MLOCK_ARGS: ReadonlyArray<string> = ['--load-mode', 'mmap+mlock'];

/** Whether `args` lock the model in memory (`--load-mode mlock` or `mmap+mlock`, `-lm` included). */
export const locksMemory = (args: ReadonlyArray<string>): boolean =>
  Arr.some(args, (a, i) => {
    if (!Arr.contains(['--load-mode', '-lm'], flagNameOf(a))) return false;
    const [, inline] = Str.split(a, '=');
    const value = inline ?? args[i + 1] ?? '';
    return value === 'mlock' || value === 'mmap+mlock';
  });

/**
 * What the MoE cache takes on each card of `fit`. llama-server splits it like the layers (`ts`) and sizes it for the
 * card that is short first; more than the experts themselves is of no use. Empty when a card has no room for it.
 */
const withCache = (fit: Fit, cache: { readonly ts: ReadonlyArray<number>; readonly expertBytes: number }): Fit => {
  const shares = Arr.map(fit.vram, (_, i) => (fit.vram.length === 1 ? 1 : (cache.ts[i] ?? 0)));
  const sum = Num.sumAll(shares);
  const total = Arr.reduce(fit.vram, cache.expertBytes, (least, { budget, bytes }, i) => {
    const share = shares[i] ?? 0;
    return share > 0 ? Math.min(least, (Math.max(0, budget - bytes) * sum) / share) : least;
  });
  return { ...fit, vram: Arr.map(fit.vram, (v, i) => ({ ...v, cacheBytes: (total * (shares[i] ?? 0)) / sum })) };
};

const cachedBytes = (fit: Fit): number => Num.sumAll(Arr.map(fit.vram, (v) => v.cacheBytes ?? 0));

const positive = (n: number | undefined): n is number => n !== undefined && n !== 0;

const idsOf = (cards: ReadonlyArray<BenchDevice>): string =>
  Arr.join(
    Arr.map(cards, (d) => d.id),
    ',',
  );

/**
 * Rule-based recommendation (adapted from llama-tui's estimator): CUDA cards then Vulkan (duplicates and iGPU excluded),
 * `-ncmoe` for MoEs that overflow, partial `-ngl` for dense models, then CPU only. The “100 GB model” preset puts the
 * experts in RAM right away across all cards and accepts a RAM overflow (mmap: re-reads from NVMe).
 */
export const estimate = (input: EstimateInput): Estimate => {
  const { model, hw, mmprojBytes, draftBytes } = input;
  const pinned: BenchParams = input.pinned ?? {};
  const pinnedCtx = positive(input.ctx) ? Option.some(input.ctx) : Option.none<number>();
  const preset = presetOf(input.preset);
  const L = model.blockCount;
  const isMoe = model.expertCount > 0 && Arr.some(model.tensors, (t) => EXPERT_TENSORS.test(t.name));
  const allowOverflow = input.preset === 'big';
  // As llama.cpp by itself: the efficiency cores of a hybrid CPU would slow the others down.
  const { performanceCores, physicalCores } = hw.cpu;
  const threads = pinned.t ?? Math.max(1, performanceCores);
  const coreKind = pinned.t === undefined && performanceCores < physicalCores ? 'performance' : 'physical';
  const batch = pinned.b ?? DEFAULT_BATCH;
  const noFa = pinned.fa === 'off';
  const byId = new Map(Arr.map(hw.devices, (d) => [d.id, d] as const));

  const gpus = Arr.filter(gpuDevices(hw.devices), (d) => budgetBytes(d) >= TS_UNIT);
  // CUDA first (in --list-devices order: CUDA0 is the fastest card here), then the others.
  const cuda = Arr.filter(gpus, (d) => d.backend === 'CUDA');
  const ordered = Arr.appendAll(
    cuda,
    Arr.filter(gpus, (d) => d.backend !== 'CUDA'),
  );

  const sets: Array<ReadonlyArray<BenchDevice>> = [];
  const addSet = (s: ReadonlyArray<BenchDevice>): void => {
    if (Arr.isReadonlyArrayNonEmpty(s) && !Arr.some(sets, (x) => idsOf(x) === idsOf(s))) sets.push(s);
  };
  if (pinned.dev !== undefined) addSet(Arr.getSomes(Arr.map(pinned.dev, (id) => Option.fromNullishOr(byId.get(id)))));
  else {
    // Each CUDA card alone, the CUDA pair, then the other cards alone (slower here), then all of them.
    for (const d of cuda) addSet([d]);
    if (cuda.length >= 2) addSet(cuda);
    for (const d of ordered) addSet([d]);
    addSet(ordered);
  }
  const widest = Arr.reduce(sets, Arr.empty<BenchDevice>() as ReadonlyArray<BenchDevice>, (a, s) =>
    s.length > a.length ? s : a,
  );
  const kinds: Array<Kind> = [];
  if (input.preset === 'big' && Arr.isReadonlyArrayNonEmpty(widest)) {
    if (isMoe) kinds.push({ name: 'moe-cpu', cards: widest });
    kinds.push({ name: 'partial', cards: widest });
  } else if (Arr.isReadonlyArrayNonEmpty(widest)) {
    for (const s of sets) kinds.push({ name: 'gpu', cards: s });
    if (isMoe) kinds.push({ name: 'moe-cpu', cards: widest });
    kinds.push({ name: 'partial', cards: widest });
  }
  kinds.push({ name: 'cpu', cards: [] });

  // Without flash attention, f8_e4m3 (no FA needed, half of f16) is the fallback when f16 does not fit.
  const kvs: ReadonlyArray<Kv> = noFa
    ? pinned.ctk !== undefined && pinned.ctv !== undefined
      ? ['f16']
      : ['f16', 'f8_e4m3']
    : pinned.ctk !== undefined
      ? [pinned.ctk === 'f16' ? 'f16' : 'q8_0']
      : preset.kvPreferred === 'f16'
        ? ['f16', 'q8_0']
        : ['q8_0'];
  const firstKv: Kv = kvs[0] ?? 'q8_0';
  const ubs: ReadonlyArray<number> =
    pinned.ub !== undefined ? [pinned.ub] : preset.ub === 512 ? [512] : [preset.ub, 512];
  const modelCtx = model.contextLength !== 0 ? model.contextLength : preset.ctxMin;
  const ctxMax = Math.max(preset.ctxMin, Math.floor(modelCtx / 1024) * 1024);

  const largestTensor = (which: (t: TensorInfo) => boolean): number =>
    Arr.reduce(model.tensors, 0, (max, t) => (which(t) ? Math.max(max, t.bytes) : max));
  /** What the first card copies, one at a time, to compute the experts or the layers left in RAM. */
  const copiedOf: Readonly<Record<Kind['name'], number>> = {
    gpu: 0,
    'moe-cpu': largestTensor((t) => EXPERT_TENSORS.test(t.name)),
    partial: largestTensor((t) => Str.startsWith('blk.')(t.name)),
    cpu: 0,
  };

  /**
   * -ts proportional to each card's budget, minus its compute buffer (with `copies` of its inputs) and, on the first
   * one, the projector, the draft model and the recurrent state; none on a single card.
   */
  const tsOf = (
    { name, cards }: Kind,
    { ctx, kv, ub, copies }: { readonly ctx: number; readonly kv: Kv; readonly ub: number; readonly copies: number },
  ): Option.Option<Array<number>> => {
    if (cards.length < 2) return Option.none();
    const cache = { k: pinned.ctk ?? kv, v: pinned.ctv ?? kv };
    const sizing = computeSizing({ ctx, kv: cache, ub, params: pinned, cards, copies });
    const extras = mmprojBytes + draftBytes + recurrentBytes(model, SERVER_SLOTS);
    return Option.some(
      Arr.map(cards, (d, i) => {
        const first = i === 0;
        const compute = cardComputeBytes(model, {
          ...sizing,
          first,
          // Where the output goes unless the last share is tiny; `measurePlacement` then places it from the split.
          output: i === cards.length - 1,
          copiedBytes: first ? copiedOf[name] : 0,
          cpuLayers: first && name === 'partial',
        });
        const room = budgetBytes(d) - compute - (first ? extras : 0);
        return Math.max(1, Math.round(Math.max(0, room) / TS_UNIT));
      }),
    );
  };

  /** The smallest RAM need among the candidates that fit in VRAM but not in RAM: why nothing fits, if nothing does. */
  // Typed by its assertion: set inside `tryParams`, which a declared type's narrowing to `null` would not see
  let ramBlocked = null as number | null;

  const tryParams = (params: BenchParams, ctx: number, kv: Kv, ub: number): Option.Option<Tried> => {
    const p: BenchParams = { ...params, ...pinned };
    const pi: PlacementInput = {
      model,
      devices: hw.devices,
      params: p,
      ctx,
      kv: { k: p.ctk ?? kv, v: p.ctv ?? kv },
      ub: p.ub ?? ub,
      mmprojBytes,
      draftBytes,
      ramAvailableBytes: hw.ramAvailableBytes,
    };
    const m = measurePlacement(pi);
    const fit = fitOf({ ...pi, measured: m });
    const okRam = allowOverflow || m.ram <= hw.ramAvailableBytes;
    if (fit.verdict !== 'no' && !okRam) ramBlocked = Math.min(ramBlocked ?? m.ram, m.ram);
    return fit.verdict !== 'no' && okRam ? Option.some({ params: p, ctx, kv, ub, fit, m }) : Option.none();
  };

  const common = (kv: Kv, ub: number): BenchParams => ({
    ...(noFa ? {} : { fa: 'on' as const }),
    ctk: kv,
    ctv: kv,
    t: threads,
    b: batch,
    ub,
  });

  /** The first `n` of `ns` whose flags fit. */
  const firstFit = (ns: Iterable<number>, flags: (n: number) => BenchParams, ctx: number, kv: Kv, ub: number) => {
    for (const n of ns) {
      const r = tryParams(flags(n), ctx, kv, ub);
      if (Option.isSome(r)) return r;
    }
    return Option.none<Tried>();
  };

  const upFrom1 = function* (): Generator<number> {
    for (let n = 1; n <= L; n++) yield n;
  };
  const downTo1 = function* (): Generator<number> {
    // -ngl L leaves one layer in RAM: the output counts as one.
    for (let n = L; n >= 1; n--) yield n;
  };

  const fitKind = (k: Kind, ctx: number, kv: Kv, ub: number): Option.Option<Tried> => {
    if (kv === 'f8_e4m3' && !Arr.every(k.cards, fp8Backend)) return Option.none();
    const dev = Arr.map(k.cards, (d) => d.id);
    const splitFor = (copies: number) => {
      const ts = tsOf(k, { ctx, kv, ub, copies });
      return (extra: BenchParams): BenchParams => ({
        ngl: 'all',
        ...extra,
        dev,
        ...(Option.isSome(ts) ? { ts: ts.value } : {}),
        ...common(kv, ub),
      });
    };
    const placed = splitFor(1);
    switch (k.name) {
      case 'gpu': {
        // Split for the copies of the pipeline when they fit, else for the single one llama.cpp falls back to.
        const piped = k.cards.length > 1 ? tryParams(splitFor(PIPELINE_COPIES)({}), ctx, kv, ub) : Option.none<Tried>();
        if (Option.exists(piped, (r) => r.m.pipeline === 'on')) return piped;
        return Option.orElse(tryParams(placed({}), ctx, kv, ub), () => piped);
      }
      case 'moe-cpu':
        if (pinned.ncmoe !== undefined) return tryParams(placed({ ncmoe: pinned.ncmoe }), ctx, kv, ub);
        return firstFit(upFrom1(), (n) => placed({ ncmoe: n }), ctx, kv, ub);
      case 'partial':
        if (pinned.ngl !== undefined) return tryParams(placed({ ngl: pinned.ngl }), ctx, kv, ub);
        return firstFit(downTo1(), (n) => placed({ ngl: n }), ctx, kv, ub);
      case 'cpu':
        return tryParams({ ngl: 0, dev: ['none'], ...common(kv, ub) }, ctx, kv, ub);
    }
  };

  const ctxList = (): Arr.NonEmptyReadonlyArray<number> => {
    if (Option.isSome(pinnedCtx)) return [pinnedCtx.value];
    const out: Array<number> = [];
    for (let c = Math.min(preset.ctxTarget, ctxMax); c > preset.ctxMin; c -= CTX_STEP) out.push(c);
    return Arr.append(out, preset.ctxMin);
  };

  /** The largest context (multiple of 1024) that fits with this family. */
  const largest = (k: Kind, kv: Kv): Option.Option<Tried> => {
    for (const ub of ubs) {
      const low = fitKind(k, preset.ctxMin, kv, ub);
      if (Option.isNone(low)) continue;
      let lo = low.value;
      let a = preset.ctxMin;
      let b = ctxMax;
      const top = fitKind(k, b, kv, ub);
      if (Option.isSome(top)) return top;
      while (b - a > 1024) {
        const mid = Math.floor((a + b) / 2 / 1024) * 1024;
        const r = fitKind(k, mid, kv, ub);
        if (Option.isSome(r)) {
          a = mid;
          lo = r.value;
        } else b = mid;
      }
      return Option.some(lo);
    }
    return Option.none();
  };

  const larger = (a: Option.Option<Tried>, b: Option.Option<Tried>): Option.Option<Tried> =>
    Option.isSome(b) && (Option.isNone(a) || b.value.ctx > a.value.ctx) ? b : a;

  const search = (): Option.Option<Tried> => {
    if (preset.ctxTarget === Number.POSITIVE_INFINITY && Option.isNone(pinnedCtx)) {
      // A fallback cache type only wins with a larger context: when the preferred one cannot reach the model's.
      let found = Option.none<Tried>();
      for (const kv of kvs) {
        let best = Option.none<Tried>();
        for (const k of kinds) {
          best = larger(best, largest(k, kv));
          if (Option.isSome(best) && k.name !== 'gpu') break;
        }
        found = larger(found, best);
      }
      return found;
    }
    // One card when everything fits on it, at the target context and with the preferred cache; only then scale down.
    // A configuration with headroom wins over a simpler “tight” one.
    const target = Arr.headNonEmpty(ctxList());
    let tight = Option.none<Tried>();
    for (const k of Arr.filter(kinds, (x) => x.name === 'gpu'))
      for (const ub of ubs) {
        const r = fitKind(k, target, firstKv, ub);
        if (Option.isSome(r) && r.value.fit.verdict === 'fits') return r;
        if (Option.isNone(tight)) tight = r;
      }
    if (Option.isSome(tight)) return tight;
    for (const k of kinds)
      for (const kv of kvs)
        for (const ctx of ctxList())
          for (const ub of ubs) {
            const r = fitKind(k, ctx, kv, ub);
            if (Option.isSome(r)) return r;
          }
    return Option.none();
  };

  const found = search();
  const warnings: Array<string> = [];
  if (positive(pinned.ncmoe) && !isMoe) warnings.push('dense model: -ncmoe has no effect');

  if (Option.isNone(found)) {
    // Nothing fits: still show the simplest configuration, without validating it.
    const ctx = input.ctx ?? preset.ctxMin;
    const params: BenchParams = {
      ...(Arr.isReadonlyArrayNonEmpty(widest)
        ? { ngl: 'all' as const, dev: Arr.map(widest, (d) => d.id) }
        : { ngl: 0 }),
      ...common(noFa ? 'f16' : 'q8_0', 512),
      ...pinned,
    };
    const cache = cacheOf(params);
    const pi: PlacementInput = {
      model,
      devices: hw.devices,
      params,
      ctx,
      kv: cache,
      ub: params.ub ?? 512,
      mmprojBytes,
      draftBytes,
      ramAvailableBytes: hw.ramAvailableBytes,
    };
    const m = measurePlacement(pi);
    const fit = fitOf({ ...pi, measured: m });
    // The placements with weights in RAM fitted in VRAM but not in RAM: that is the limit to report, not the VRAM of
    // the all-GPU fallback shown below (#25).
    const reason =
      ramBlocked !== null
        ? `not enough RAM: ${fmtBytes(ramBlocked)} needed with weights in RAM, ${fmtBytes(hw.ramAvailableBytes)} available`
        : (fit.reason ??
          `model too large: ${fmtBytes(m.ram)} of RAM needed, ${fmtBytes(hw.ramAvailableBytes)} available`);
    return {
      ok: false,
      reason,
      preset: preset.id,
      layers: L,
      params,
      ctx,
      kv: cache.k,
      moeCache: null,
      serverArgs: [...serverArgs(params), '-c', String(ctx), '--fit', 'off'],
      rows: [],
      fit: { ...fit, verdict: 'no', reason },
      ramOverflowBytes: Math.max(0, m.ram - hw.ramAvailableBytes),
      diskReadBytesPerToken: 0,
      warnings: [...warnings, ...m.issues],
    };
  }

  const { params, ctx } = found.value;
  /**
   * The same flags with every expert in RAM and the MoE cache in the VRAM left; none when llama-server has no such cache
   * or no room for it, when the experts do not all fit in a RAM that must hold them, or when the cards hold the whole
   * model: the cache is then no faster and only takes RAM (the preset for large models puts experts there regardless).
   */
  const cachedPlacement = (): Option.Option<Pick<Tried, 'm' | 'fit'>> => {
    const placed = pinned.ncmoe !== undefined || params.ot !== undefined || params.sm === 'row';
    if (input.hasMoeCache !== true || !isMoe || params.ngl !== 'all' || !positive(params.ncmoe) || placed)
      return Option.none();
    const withExperts = (n: number) => tryParams({ ...params, ncmoe: n }, ctx, found.value.kv, found.value.ub);
    if (Option.isSome(withExperts(0))) return Option.none();
    return Option.flatMap(withExperts(L), (tried) => {
      const filled = withCache(tried.fit, { ts: params.ts ?? [], expertBytes: tried.m.cpuExpertsBytes });
      return cachedBytes(filled) > 0 ? Option.some({ m: tried.m, fit: filled }) : Option.none();
    });
  };
  const cached = cachedPlacement();
  /** As llama.cpp decides (`common_moe_cache_fit`): for CUDA cards alone, with 4 GiB of RAM to spare; else it uses mmap. */
  const locked =
    Option.isSome(cached) &&
    Arr.every(params.dev ?? [], (id) => byId.get(id)?.backend === 'CUDA') &&
    hw.ramAvailableBytes >= cached.value.m.ram + PINNED_RESERVE;
  const moeCache = Option.isSome(cached) && (input.moeCache ?? locked);
  const { m, fit } = moeCache ? cached.value : found.value;
  // Rows from the final flags: a pinned -fa or cache type wins over the searched one (#36).
  const cache = cacheOf(params);
  const kv = cache.k;
  const kvLabel = cache.k === cache.v ? cache.k : `${cache.k} / ${cache.v}`;
  const quantized = !FLOAT_KV.has(cache.k) || !FLOAT_KV.has(cache.v);
  const fp8 = cache.k === 'f8_e4m3' || cache.v === 'f8_e4m3';
  const ramOverflowBytes = Math.max(0, m.ram - hw.ramAvailableBytes);
  const activeCpu =
    (isMoe ? (m.cpuExpertsBytes * model.expertUsedCount) / Math.max(1, model.expertCount) : 0) + m.cpuOtherBytes;
  const diskReadBytesPerToken =
    ramOverflowBytes > 0 && m.cpuWeights > 0 ? activeCpu * Math.min(1, ramOverflowBytes / m.cpuWeights) : 0;
  const ncmoe = positive(params.ncmoe) ? Option.some(params.ncmoe) : Option.none<number>();
  const mlock =
    params.ngl !== 'all' &&
    m.cpuWeights > 0 &&
    ramOverflowBytes === 0 &&
    hw.ramAvailableBytes - m.ram >= 2 * GiB &&
    Option.isNone(ncmoe);
  const numa = hw.cpu.numaNodes > 1;
  // The output is the first layer that -ngl offloads.
  const layersInRam = Predicate.isNumber(params.ngl) ? Num.clamp(L + 1 - params.ngl, { minimum: 0, maximum: L }) : 0;

  const rows: Array<Recommendation> = [];
  const row = (flag: string, value: string, why: string): void => {
    rows.push({ flag, value, why });
  };
  const totalBudget = Num.sumAll(Arr.map(fit.vram, (v) => v.budget));
  const cards = Arr.join(m.used, ', ');
  if (moeCache) {
    row(
      '-cmoe',
      '',
      locked
        ? `all experts in RAM: ${fmtBytes(m.cpuExpertsBytes)} locked, which other programs cannot use`
        : `all experts in RAM (${fmtBytes(m.cpuExpertsBytes)}), read from the model file as they are needed`,
    );
    row('--moe-cache-fit', '', `the most used experts are copied to ${cards}, about ${fmtBytes(cachedBytes(fit))}`);
  } else if (params.ngl === 'all' && Option.isSome(ncmoe))
    row(
      '-ncmoe',
      String(ncmoe.value),
      input.preset === 'big'
        ? `${firstLayers(ncmoe.value)} in RAM; attention, norms and remaining experts on ${cards}`
        : `${firstLayers(ncmoe.value)} in RAM (${fmtBytes(m.cpuExpertsBytes)})`,
    );
  if (params.ngl === 'all')
    row(
      '-ngl',
      'all',
      Option.isSome(ncmoe)
        ? 'all layers on GPU, except the experts above'
        : `${fmtBytes(m.gpuWeights)} of weights fit in ${fmtBytes(totalBudget)} usable`,
    );
  else if (Predicate.isNumber(params.ngl) && params.ngl > 0)
    row(
      '-ngl',
      String(params.ngl),
      layersInRam > 0
        ? `the output and ${L - layersInRam} of ${L} layers fit, the rest in RAM`
        : `${L} of ${L} layers fit`,
    );
  else row('-ngl', '0', 'not a single layer fits: everything in RAM');
  if (params.dev !== undefined && params.dev[0] !== 'none')
    row(
      '-dev',
      Arr.join(params.dev, ','),
      params.dev.length === 1
        ? 'single card: no PCIe hop'
        : `${params.dev.length} cards, each with its own compute buffers`,
    );
  if (params.ts !== undefined)
    row(
      '-ts',
      Arr.join(
        Arr.map(params.ts, (x) => String(x)),
        ',',
      ),
      'split by the usable VRAM of each card',
    );
  const kvTotal = Num.sumAll(m.vram.values()) + m.ram;
  row('-c', String(ctx), `${fmtBytes(kvTotal)} estimated in total, ${kvLabel} KV cache included, margin kept`);
  if (params.fa !== undefined)
    row(
      '-fa',
      params.fa,
      params.fa === 'on'
        ? quantized
          ? 'required for the quantized KV cache'
          : 'faster attention, smaller compute buffers'
        : params.fa === 'auto'
          ? 'pinned: llama.cpp decides'
          : 'pinned: attention without flash attention',
    );
  row(
    '-ctk / -ctv',
    kvLabel,
    pinned.ctk !== undefined || pinned.ctv !== undefined
      ? 'pinned'
      : quantized
        ? 'cache halved, negligible loss'
        : fp8
          ? 'cache halved, works without flash attention'
          : 'the budget allows it, no loss',
  );
  row('-t', String(threads), `${threads} ${coreKind} ${threads === 1 ? 'core' : 'cores'}`);
  if (moeCache && pinned.ub === undefined && pinned.b === undefined)
    row('-b / -ub', '', 'picked by llama-server when it loads the model, up to 8192');
  else if (moeCache && pinned.ub === undefined) row('-b / -ub', String(batch), 'pinned; -ub is picked by llama-server');
  else if (moeCache && pinned.b === undefined)
    row('-b / -ub', String(params.ub), 'pinned; -b is picked by llama-server');
  else
    row(
      '-b / -ub',
      `${batch} / ${params.ub}`,
      params.ub === 512 && batch === DEFAULT_BATCH ? 'default' : 'faster prompt processing, enough VRAM headroom',
    );
  row('--fit', 'off', 'what gets measured is exactly what gets written');
  if (mlock) row('--load-mode', 'mmap+mlock', 'whole model locked in memory, enough RAM');
  if (numa) row('--numa', 'distribute', 'several NUMA nodes');

  if (params.ngl !== 0 && layersInRam > 0) warnings.push(`slow generation: ${layersInRam} of ${L} layers in RAM`);
  if (moeCache) {
    warnings.push('all experts in RAM: slower generation than a model that fits on the cards');
    if (!locked) warnings.push('llama-server cannot lock the experts in RAM: the cache may be slower than -ncmoe');
  } else if (Option.isSome(ncmoe)) warnings.push(`${firstLayers(ncmoe.value)} in RAM: slower generation`);
  if (params.ngl === 0) warnings.push('not enough VRAM: everything in RAM');
  if (ramOverflowBytes > 0)
    warnings.push(
      `overflows RAM by ${fmtBytes(ramOverflowBytes)}: NVMe read ≈ ${fmtBytes(diskReadBytesPerToken)} per generated token`,
    );
  if (fit.verdict === 'tight' && fit.reason !== null && Str.isNonEmpty(fit.reason) && ramOverflowBytes === 0)
    warnings.push(fit.reason);
  if (m.pipeline === 'dropped')
    warnings.push(
      'not enough VRAM for the 4 copies of pipeline parallelism: llama-server retries without it and loads all the same',
    );
  if (params.fa === 'off' && quantized) warnings.push('a quantized KV cache needs flash attention: -fa off may fail');
  const noFp8 = Arr.filter(params.dev ?? [], (id) => {
    const d = byId.get(id);
    return d !== undefined && !fp8Backend(d);
  });
  if (fp8 && Arr.isArrayNonEmpty(noFp8))
    warnings.push(`only CUDA and the CPU support an f8_e4m3 KV cache: ${Arr.join(noFp8, ', ')} may fail`);
  warnings.push(...m.issues);

  return {
    ok: true,
    reason: null,
    preset: preset.id,
    layers: L,
    params,
    ctx,
    kv,
    moeCache: Option.isSome(cached) ? moeCache : null,
    serverArgs: [
      ...(moeCache ? [...serverArgs(moeCacheParams({ params, pinned })), ...MOE_CACHE_ARGS] : serverArgs(params)),
      '-c',
      String(ctx),
      '--fit',
      'off',
      ...(mlock ? MLOCK_ARGS : []),
      ...(numa ? ['--numa', 'distribute'] : []),
    ],
    rows,
    fit,
    ramOverflowBytes,
    diskReadBytesPerToken,
    warnings,
  };
};
