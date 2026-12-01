import {
  type BenchDevice,
  type BenchParams,
  type CacheType,
  computeBytes,
  type Estimate,
  type Fit,
  fmtBytes,
  GiB,
  gpuDevices,
  type KvTypes,
  MiB,
  type Objective,
  type PresetRef,
  type Recommendation,
  serverArgs,
  type TuningHardware,
} from '@llama-webui/shared';
import { Array as Arr, Number as Num, Option, Predicate, String as Str } from 'effect';
import type { ModelInfo } from '../models/gguf.ts';
import { EXPERTS } from '../models/sizes.ts';
import { budgetBytes } from './memory.ts';
import { fitOf, measurePlacement, type PlacementInput, type PlacementMeasure } from './placement.ts';

export interface EstimateInput {
  readonly model: ModelInfo;
  readonly hw: TuningHardware;
  /** The slug of the preset, as the estimate gives it back. */
  readonly preset: PresetRef;
  /** What the preset asks for (`recommend` resolves it). */
  readonly objective: Objective;
  readonly mmprojBytes: number;
  /** The draft model's file, on the first card with the compute buffers (its own KV cache is not modelled). */
  readonly draftBytes: number;
  /** Values pinned by the user: the search finds the best placement under these constraints. */
  readonly pinned?: BenchParams | undefined;
  /** Pinned context (0 counts as none). */
  readonly ctx?: number | undefined;
}

type Kv = 'f16' | 'q8_0' | 'f8_e4m3';
const CTX_STEP = 4096;
const TS_UNIT = 256 * MiB;
const DEFAULT_BATCH = 2048;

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
    const [flag, inline] = Str.split(a, '=');
    if (flag !== '--load-mode' && flag !== '-lm') return false;
    const value = inline ?? args[i + 1] ?? '';
    return value === 'mlock' || value === 'mmap+mlock';
  });

const positive = (n: number | undefined): n is number => n !== undefined && n !== 0;

const idsOf = (cards: ReadonlyArray<BenchDevice>): string =>
  Arr.join(
    Arr.map(cards, (d) => d.id),
    ',',
  );

/**
 * Rule-based recommendation (adapted from llama-tui's estimator): CUDA cards then Vulkan (duplicates and iGPU excluded),
 * `-ncmoe` for MoEs that overflow, partial `-ngl` for dense models, then CPU only, under the preset's objective. A
 * `wide` placement puts the experts in RAM right away across all cards; `ramOverflow = allow` accepts a RAM overflow
 * (mmap: re-reads from NVMe).
 */
export const estimate = (input: EstimateInput): Omit<Estimate, 'space' | 'emits'> => {
  const { model, hw, mmprojBytes, draftBytes } = input;
  const pinned: BenchParams = input.pinned ?? {};
  const pinnedCtx = positive(input.ctx) ? Option.some(input.ctx) : Option.none<number>();
  const { objective } = input;
  // `unlimited`: the largest context that fits
  const ctxTarget = objective.ctxTarget === 'unlimited' ? Number.POSITIVE_INFINITY : objective.ctxTarget;
  const wide = objective.placement === 'wide';
  const L = model.blockCount;
  const isMoe = model.expertCount > 0 && Arr.some(model.tensors, (t) => EXPERTS.test(t.name));
  const allowOverflow = objective.ramOverflow === 'allow';
  const threads = pinned.t ?? Math.max(1, hw.cpu.physicalCores);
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
  if (wide && Arr.isReadonlyArrayNonEmpty(widest)) {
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
      : objective.kvPreferred === 'f16'
        ? ['f16', 'q8_0']
        : ['q8_0'];
  const firstKv: Kv = kvs[0] ?? 'q8_0';
  const ubs: ReadonlyArray<number> =
    pinned.ub !== undefined ? [pinned.ub] : objective.ub === 512 ? [512] : [objective.ub, 512];
  const modelCtx = model.contextLength !== 0 ? model.contextLength : objective.ctxMin;
  const ctxMax = Math.max(objective.ctxMin, Math.floor(modelCtx / 1024) * 1024);

  /** -ts proportional to each card's budget, minus the buffers on the first one; none on a single card. */
  const tsOf = (cards: ReadonlyArray<BenchDevice>, ub: number): Option.Option<Array<number>> => {
    if (cards.length < 2) return Option.none();
    const extras = computeBytes(model, ub) + mmprojBytes + draftBytes;
    return Option.some(
      Arr.map(cards, (d, i) => Math.max(1, Math.round(Math.max(0, budgetBytes(d) - (i === 0 ? extras : 0)) / TS_UNIT))),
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
    for (let n = L - 1; n >= 1; n--) yield n;
  };

  const fitKind = (k: Kind, ctx: number, kv: Kv, ub: number): Option.Option<Tried> => {
    if (kv === 'f8_e4m3' && !Arr.every(k.cards, fp8Backend)) return Option.none();
    const dev = Arr.map(k.cards, (d) => d.id);
    const ts = tsOf(k.cards, ub);
    const placed = (extra: BenchParams): BenchParams => ({
      ngl: 'all',
      ...extra,
      dev,
      ...(Option.isSome(ts) ? { ts: ts.value } : {}),
      ...common(kv, ub),
    });
    switch (k.name) {
      case 'gpu':
        return tryParams(placed({}), ctx, kv, ub);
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
    for (let c = Math.min(ctxTarget, ctxMax); c > objective.ctxMin; c -= CTX_STEP) out.push(c);
    return Arr.append(out, objective.ctxMin);
  };

  /** The largest context (multiple of 1024) that fits with this family. */
  const largest = (k: Kind, kv: Kv): Option.Option<Tried> => {
    for (const ub of ubs) {
      const low = fitKind(k, objective.ctxMin, kv, ub);
      if (Option.isNone(low)) continue;
      let lo = low.value;
      let a = objective.ctxMin;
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
    if (ctxTarget === Number.POSITIVE_INFINITY && Option.isNone(pinnedCtx)) {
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
    const ctx = input.ctx ?? objective.ctxMin;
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
      preset: input.preset,
      params,
      ctx,
      kv: cache.k,
      serverArgs: [...serverArgs(params), '-c', String(ctx), '--fit', 'off'],
      rows: [],
      fit: { ...fit, verdict: 'no', reason },
      ramOverflowBytes: Math.max(0, m.ram - hw.ramAvailableBytes),
      diskReadBytesPerToken: 0,
      warnings: [...warnings, ...m.issues],
    };
  }

  const { params, ctx, m, fit } = found.value;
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

  const rows: Array<Recommendation> = [];
  const row = (flag: string, value: string, why: string): void => {
    rows.push({ flag, value, why });
  };
  const totalBudget = Num.sumAll(Arr.map(fit.vram, (v) => v.budget));
  const cards = Arr.join(m.used, ', ');
  if (params.ngl === 'all' && Option.isSome(ncmoe))
    row(
      '-ncmoe',
      String(ncmoe.value),
      wide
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
    row('-ngl', String(params.ngl), `${params.ngl} of ${L} layers fit, the rest in RAM`);
  else row('-ngl', '0', 'not a single layer fits: everything in RAM');
  if (params.dev !== undefined && params.dev[0] !== 'none')
    row(
      '-dev',
      Arr.join(params.dev, ','),
      params.dev.length === 1
        ? 'single card: no PCIe hop'
        : `${params.dev.length} cards, ${params.dev[0]} gets the compute buffers`,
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
  row('-t', String(threads), `${threads} physical ${threads === 1 ? 'core' : 'cores'}`);
  row(
    '-b / -ub',
    `${batch} / ${params.ub}`,
    params.ub === 512 && batch === DEFAULT_BATCH ? 'default' : 'faster prompt processing, enough VRAM headroom',
  );
  row('--fit', 'off', 'what gets measured is exactly what gets written');
  if (mlock) row('--load-mode', 'mmap+mlock', 'whole model locked in memory, enough RAM');
  if (numa) row('--numa', 'distribute', 'several NUMA nodes');

  if (Predicate.isNumber(params.ngl) && params.ngl > 0)
    warnings.push(`slow generation: ${L - params.ngl} of ${L} layers in RAM`);
  if (Option.isSome(ncmoe)) warnings.push(`${firstLayers(ncmoe.value)} in RAM: slower generation`);
  if (params.ngl === 0) warnings.push('not enough VRAM: everything in RAM');
  if (ramOverflowBytes > 0)
    warnings.push(
      `overflows RAM by ${fmtBytes(ramOverflowBytes)}: NVMe read ≈ ${fmtBytes(diskReadBytesPerToken)} per generated token`,
    );
  if (fit.verdict === 'tight' && fit.reason !== null && Str.isNonEmpty(fit.reason) && ramOverflowBytes === 0)
    warnings.push(fit.reason);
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
    preset: input.preset,
    params,
    ctx,
    kv,
    serverArgs: [
      ...serverArgs(params),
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
