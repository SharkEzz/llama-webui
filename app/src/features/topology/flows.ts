import {
  bufferBytes,
  type GpuP2pStatus,
  type GpuSample,
  hostDevice,
  type ModelPlacement,
  type PlacementBuffer,
  pcieBps,
  placementTotals,
  type ServerState,
  type Snapshot,
  type TopologyGraph,
  type TopologyLink,
  type TopologyNode,
} from '@llama-webui/shared';
import type { Tone } from '@/components/glass/tones';
import { fmt, formatBps, formatBytes, formatPct, num, plural } from '@/lib/format';

/*
 * Projects the snapshot (existing measurements) onto the hardware graph: what flows over each link and what to say
 * about each node. Pure functions, tested without a DOM.
 */

/** Throughput under which a link counts as idle, and the top of the log scale its streaks are drawn on. */
export const FLOOR_BPS = 1e5;
export const CEIL_BPS = 20e9;

/** How close to its limit a link or a tank is; always shown next to its figure, never by color alone. */
export type Level = 'ok' | 'warn' | 'crit';

/** Share of a link's current capacity from which it turns amber, then red. */
export const LINK_WARN = 0.7;
export const LINK_CRIT = 0.9;
/** Fill (%) from which a tank's bar and figure turn amber, then red. */
export const FILL_WARN_PCT = 85;
export const FILL_CRIT_PCT = 95;
/** Share of the capacity from which a badge spells it out: below, the figure is noise. */
const BADGE_PCT_MIN = 0.25;
/**
 * Throughput from which a link shows its traffic (streaks and badge) while llama-server is at rest (8 MiB/s): an idle
 * GPU exchanges a few MiB/s with the host, which would otherwise keep streaks running and badges on screen, and the
 * drawing repainting. While the server loads or generates, everything from 100 kB/s shows. A block's details keep
 * every figure.
 */
export const REST_FLOOR_BPS = 8 * 1024 ** 2;

/**
 * The link's traffic is worth showing (streaks, track, badge): its busier direction reaches the floor. `busy`:
 * llama-server is loading, processing a prompt or generating.
 */
export function linkShown(flow: Pick<LinkFlow, 'fwdBps' | 'backBps'>, busy: boolean): boolean {
  return Math.max(flow.fwdBps ?? 0, flow.backBps ?? 0) >= (busy ? FLOOR_BPS : REST_FLOOR_BPS);
}

export function levelOf(value: number | null, warn: number, crit: number): Level {
  if (value === null) return 'ok';
  return value >= crit ? 'crit' : value >= warn ? 'warn' : 'ok';
}

export interface LinkFlow {
  /**
   * Bytes/s along the link, upstream → downstream (`from` → `to`): host → GPU, CPU → RAM writes and CPU → NVMe writes;
   * null = not measurable.
   */
  fwdBps: number | null;
  /** Bytes/s downstream → upstream: GPU → host, RAM → CPU reads and NVMe → CPU reads. */
  backBps: number | null;
  /**
   * Memory link without a perf measurement: CPU activity as a % of the machine (0–100), llama-server's scaled to the
   * thread count, otherwise the machine's, as a fallback.
   */
  activity: number | null;
  /** Link capacity in its current state (current Gen/width) and at its maximum; null = unknown. */
  capacityBps: number | null;
  maxBps: number | null;
  /** Busier direction over the current capacity (each direction has the full capacity); null = one of them unknown. */
  ratio: number | null;
  level: Level;
}

export interface Fact {
  label: string;
  value: string;
}

/** What a tank layer holds: the model's buffers (from the loading logs), the rest of the memory in use. */
export type LayerKind = 'model' | 'kv' | 'moe' | 'compute' | 'draft' | 'overhead' | 'other' | 'used';

/** Every hoverable slice of a GPU VRAM bar: its filled layers, plus the unallocated remainder. */
export type LayerSegmentKind = LayerKind | 'free';

/** The layers of a GPU whose split is known, in the order of its bar. */
export const GPU_LAYER_KINDS = [
  'model',
  'kv',
  'moe',
  'compute',
  'draft',
  'overhead',
  'other',
] as const satisfies readonly LayerKind[];

export interface TankLayer {
  kind: LayerKind;
  /** Share of the tank's capacity (0..100). */
  pct: number;
  /** Bytes of the tank this layer takes: measured, or the size the logs announce, shrunk with the others to the measurement. */
  bytes: number;
  /** The size the logs announce for it, when the layer is shrunk below it (see `gpuTank`). */
  announcedBytes?: number;
}

export interface LayerSlice {
  kind: LayerSegmentKind;
  label: string;
  bytes: number;
  pct: number;
  /** The size the logs announce, when the slice is shrunk below it: the one the block's details list. */
  announcedBytes?: number;
}

export const LAYER_LABEL = {
  model: 'Model',
  kv: 'KV cache',
  moe: 'MoE cache',
  compute: 'Compute buffers',
  draft: 'Draft model',
  overhead: 'Runtime overhead',
  other: 'Other VRAM',
  used: 'Used VRAM',
  free: 'Free VRAM',
} as const satisfies Record<LayerSegmentKind, string>;

export interface NodeLive {
  /** 0..100: load (GPU, CPU utilization, a drive's share of its link); null = unknown. */
  loadPct: number | null;
  /** 0..100: fill (VRAM, RAM); null = not applicable. */
  fillPct: number | null;
  fillLevel: Level;
  /** Total memory capacity of a tank (VRAM, RAM), in bytes; null = not a tank or unknown. */
  capacityBytes: number | null;
  /** Tank contents from the bottom up; their sum is the measured fill. Empty: not a tank, or nothing known. */
  layers: TankLayer[];
  /** Load of each CPU thread (0..100); empty for other blocks or without a sample. */
  cores: readonly number[];
  /** Hidden or suspended card: dimmed, no values. */
  dim: boolean;
  /** Figure shown under the name; null = the name alone. */
  headline: string | null;
  /** 0..100: bar drawn next to the headline (load); null = no bar. */
  barPct: number | null;
  /** Second line under the name (memory in use); null = none. */
  sub: string | null;
  /** Lanes the link of a card in a slot trained at; null = not a card in a slot, or unknown. */
  lanes: number | null;
  /** Every figure of the block, for its detail panel. */
  facts: Fact[];
}

/** Values of a block that is not a tank and has nothing to add to its name and headline. */
const PLAIN: Pick<NodeLive, 'fillLevel' | 'capacityBytes' | 'layers' | 'cores' | 'barPct' | 'sub' | 'lanes'> = {
  fillLevel: 'ok',
  capacityBytes: null,
  layers: [],
  cores: [],
  barPct: null,
  sub: null,
  lanes: null,
};

const linkLabel = (gen: number | null | undefined, width: number | null | undefined) =>
  gen != null && width != null ? `Gen${gen} x${width}` : null;
const sum = (xs: (number | null)[]) => {
  const known = xs.filter((x): x is number => x !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
};

/** `proc.cpuPct` counts in cores (up to N × 100): scaled to the machine for a common scale with `system.cpuPct`. */
function cpuActivity(snapshot: Snapshot | null, cpu: TopologyNode | undefined): number | null {
  const threads = snapshot?.system?.corePct.length || Number(cpu?.detail.logicalThreads) || 0;
  const proc = snapshot?.proc?.cpuPct;
  if (proc != null && threads > 0) return Math.min(100, proc / threads);
  return snapshot?.system?.cpuPct ?? null;
}

const gpuOf = (snapshot: Snapshot | null, node: TopologyNode): GpuSample | undefined =>
  node.busId ? snapshot?.allGpus.find((g) => g.busId === node.busId) : undefined;

type Unrated = Omit<LinkFlow, 'ratio' | 'level'>;

export function linkFlows(graph: TopologyGraph, snapshot: Snapshot | null): Map<string, LinkFlow> {
  const out = new Map<string, LinkFlow>();
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const perDisk = snapshot?.disk?.perDisk;

  const base = (l: TopologyLink, gen = l.genCur, width = l.widthCur): Unrated => ({
    fwdBps: null,
    backBps: null,
    activity: null,
    capacityBps: l.kind === 'pcie' ? pcieBps(gen ?? l.genMax, width ?? l.widthMax) : null,
    maxBps: l.kind === 'pcie' ? pcieBps(l.genMax, l.widthMax) : null,
  });
  const set = (l: TopologyLink, f: Unrated) => {
    const peak = f.fwdBps === null && f.backBps === null ? null : Math.max(f.fwdBps ?? 0, f.backBps ?? 0);
    const ratio = peak !== null && f.capacityBps ? peak / f.capacityBps : null;
    out.set(l.id, { ...f, ratio, level: levelOf(ratio, LINK_WARN, LINK_CRIT) });
  };

  const leaves = graph.links.filter((l) => byId.get(l.to)?.kind !== 'chipset');
  for (const l of leaves) {
    const to = byId.get(l.to);
    if (!to) continue;
    if (l.kind === 'memory') {
      // CPU → RAM: writes; RAM → CPU: reads (memory controller, everything included). Without perf: activity.
      const bw = snapshot?.system?.memBw ?? null;
      set(l, {
        ...base(l),
        fwdBps: bw ? bw.writeBps : null,
        backBps: bw ? bw.readBps : null,
        activity: bw ? null : cpuActivity(snapshot, byId.get(l.from)),
      });
    } else if (to.kind === 'gpu') {
      const g = gpuOf(snapshot, to);
      set(l, {
        // The link its traffic was read on, not the one it has slowed down to since.
        ...base(l, g?.pcieRateGen ?? g?.pcieGen ?? l.genCur, g?.pcieRateWidth ?? g?.pcieWidth ?? l.widthCur),
        fwdBps: g?.pcieRxBps ?? null,
        backBps: g?.pcieTxBps ?? null,
      });
    } else if (to.kind === 'nvme') {
      // This NVMe's block counters: CPU → NVMe for writes; NVMe → CPU for reads.
      const rates = to.block ? perDisk?.[to.block] : undefined;
      set(l, { ...base(l), fwdBps: rates?.writeBps ?? null, backBps: rates?.readBps ?? null });
    } else set(l, base(l));
  }
  // A chipset carries the sum of whatever sits behind it.
  for (const l of graph.links) {
    if (out.has(l.id)) continue;
    const behind = graph.links.filter((c) => c.from === l.to).map((c) => out.get(c.id));
    set(l, {
      ...base(l),
      fwdBps: sum(behind.map((f) => f?.fwdBps ?? null)),
      backBps: sum(behind.map((f) => f?.backBps ?? null)),
    });
  }
  return out;
}

export interface LinkBadge {
  /** One line per measured direction. */
  lines: Fact[];
  /** Share of the link's current capacity, written out once it matters; null below. */
  pct: string | null;
  level: Level;
}

/**
 * What a link's badge says: the exact throughput in each direction, in the words of the device at its end. Null when
 * there is nothing to say: an idle link (see linkShown), one whose traffic is not measured, an internal connection.
 */
export function linkBadge(link: TopologyLink, to: TopologyNode, flow: LinkFlow, busy: boolean): LinkBadge | null {
  if (link.kind === 'internal') return null;
  if (!linkShown(flow, busy)) return null;
  const { fwdBps, backBps } = flow;
  const line = (label: string, bps: number | null): Fact[] => (bps === null ? [] : [{ label, value: formatBps(bps) }]);
  // Words rather than arrows: memory sits behind the CPU and the devices in front, “up” would mean both.
  const lines =
    link.kind === 'memory' || to.kind === 'nvme'
      ? [...line('read', backBps), ...line('write', fwdBps)]
      : [...line(to.kind === 'chipset' ? '→ devices' : '→ GPU', fwdBps), ...line('→ host', backBps)];
  const shown = flow.ratio !== null && flow.ratio >= BADGE_PCT_MIN;
  return { lines, pct: shown ? formatPct(flow.ratio! * 100) : null, level: flow.level };
}

const pct = (part: number, total: number) => (total > 0 ? (100 * part) / total : null);

/**
 * From this much, buffers larger than the VRAM llama-server holds are told as missing from it. The logs are rounded to
 * 0.01 MiB a line, and a process always holds more than its buffers (150 MiB and up with CUDA): a small gap is already
 * a whole buffer out.
 */
const SPILL_MIN_BYTES = 16 * 1024 ** 2;

interface GpuTank {
  layers: TankLayer[];
  /** VRAM of llama-server beyond its buffers: the driver's context, a projector. Null: not known. */
  overheadBytes: number | null;
  /** VRAM in use that is not llama-server's (or not told apart from it). Null: no split. */
  otherBytes: number | null;
  /** Buffers llama-server allocated on the card that are not in its VRAM, at least; 0 = none, or not known. */
  spilledBytes: number;
}

/**
 * Layers of a GPU tank. The level is the measured VRAM; the logs say what llama-server asked for. The VRAM the driver
 * counts for the process decides between the two: what it holds beyond its buffers is overhead, and buffers it does
 * not hold are not in VRAM (a driver may place an allocation that does not fit in system memory, without an error).
 * The layers then shrink together to what is held, since nothing says which buffer is out, and `spilledBytes` says how
 * much is missing: at least, the overhead not being known. Without a figure for the process, or with an upper bound
 * only, the card's is the bound and nothing is told of the overhead. `judged`: buffers out of the VRAM are told.
 */
function gpuTank(g: GpuSample, buf: PlacementBuffer | undefined, judged: boolean): GpuTank {
  const total = g.vramTotalBytes;
  const none = { overheadBytes: null, otherBytes: null, spilledBytes: 0 };
  if (!(total > 0)) return { ...none, layers: [] };
  const used = Math.min(g.vramUsedBytes, total);
  const known = buf ? bufferBytes(buf) : 0;
  if (!buf || known <= 0) return { ...none, layers: [{ kind: 'used', pct: (100 * used) / total, bytes: used }] };
  const proc = g.procVramBytes > 0 && !g.procVramUpperBound ? Math.min(g.procVramBytes, used) : null;
  const held = proc ?? used;
  const scale = known > held ? held / known : 1;
  const overhead = proc === null ? 0 : Math.max(0, proc - known);
  const other = Math.max(0, used - (proc ?? known));
  const missing = known - held;
  const layer = (kind: LayerKind, bytes: number): TankLayer => ({ kind, pct: (100 * bytes) / total, bytes });
  /** A layer of the announced size, shrunk when the buffers exceed what is held. */
  const announced = (kind: LayerKind, bytes: number): TankLayer =>
    scale < 1 && bytes > 0 ? { ...layer(kind, bytes * scale), announcedBytes: bytes } : layer(kind, bytes);
  return {
    layers: [
      announced('model', buf.modelBytes),
      announced('kv', buf.kvBytes),
      announced('moe', buf.moeCacheBytes ?? 0),
      announced('compute', buf.computeBytes),
      announced('draft', buf.draftBytes ?? 0),
      layer('overhead', overhead),
      layer('other', other),
    ],
    overheadBytes: proc === null ? null : overhead,
    otherBytes: other,
    spilledBytes: judged && buf.estimated !== true && missing >= SPILL_MIN_BYTES ? missing : 0,
  };
}

/**
 * The VRAM of `snapshot` was read once the managed server of `state` had allocated its buffers. Before that (a load that just
 * ended, a server that replaced another), it is less than they take, or another server's.
 */
export function vramSettled(state: ServerState | undefined, snapshot: Snapshot | null): boolean {
  return state?.kind === 'ready' && snapshot?.settledPid === state.pid;
}

/**
 * Whether buffers out of the VRAM of GPU `id` are worth telling. A GPU inside the processor is left out: system memory
 * is where it works, and costs it nothing.
 */
const judgedOn = (graph: TopologyGraph, id: string, settled: boolean) =>
  settled && !graph.links.some((l) => l.to === id && l.kind === 'internal');

export interface Spill {
  nodeId: string;
  label: string;
  bytes: number;
}

/** The name of a card, with its bus address when another card of the machine has the same. */
function fullName(graph: TopologyGraph, node: TopologyNode): string {
  const twin = graph.nodes.some((n) => n !== node && n.kind === node.kind && n.label === node.label);
  return twin && node.busId ? `${node.label} (${node.busId.replace(/^0000:/, '')})` : node.label;
}

/** The GPUs whose buffers are partly out of their VRAM, with how much is missing, at least; none until `settled`. */
export function spills(
  graph: TopologyGraph,
  snapshot: Snapshot | null,
  placement: ModelPlacement | null,
  /** See `vramSettled`. */
  settled: boolean,
): Spill[] {
  return graph.nodes.flatMap((n) => {
    const g = n.kind === 'gpu' ? gpuOf(snapshot, n) : undefined;
    if (!g || g.hidden || g.suspended) return [];
    const buf = placement?.buffers.find((b) => b.busId === n.busId);
    const { spilledBytes } = gpuTank(g, buf, judgedOn(graph, n.id, settled));
    return spilledBytes > 0 ? [{ nodeId: n.id, label: fullName(graph, n), bytes: spilledBytes }] : [];
  });
}

/**
 * Data for one slice of a GPU's VRAM bar tooltip; null if capacity is unknown or the slice is empty. A slice shrunk to
 * the measurement also gives the size the logs announce, so the tooltip agrees with the block's details.
 */
export function layerSlice(live: NodeLive | undefined, kind: LayerSegmentKind): LayerSlice | null {
  if (!live || live.capacityBytes === null || !(live.capacityBytes > 0)) return null;
  if (kind === 'free') {
    const usedBytes = live.layers.reduce((s, l) => s + l.bytes, 0);
    const bytes = Math.max(0, live.capacityBytes - usedBytes);
    if (!(bytes > 0)) return null;
    return { kind: 'free', label: LAYER_LABEL.free, bytes, pct: (100 * bytes) / live.capacityBytes };
  }
  const layer = live.layers.find((l) => l.kind === kind);
  if (!layer || !(layer.bytes > 0)) return null;
  return {
    kind,
    label: LAYER_LABEL[kind],
    bytes: layer.bytes,
    pct: layer.pct,
    ...(layer.announcedBytes === undefined ? {} : { announcedBytes: layer.announcedBytes }),
  };
}

export function nodeLive(
  graph: TopologyGraph,
  snapshot: Snapshot | null,
  placement: ModelPlacement | null,
  {
    settled = false,
    flows = linkFlows(graph, snapshot),
  }: {
    /** See `vramSettled`: until then, no buffer is told as out of the VRAM. */
    settled?: boolean;
    /** Flows already computed by the caller for this snapshot (avoids recomputing them). */
    flows?: Map<string, LinkFlow>;
  } = {},
): Map<string, NodeLive> {
  const out = new Map<string, NodeLive>();
  const uplink = (id: string) => graph.links.find((l) => l.to === id);
  const bufferOf = (busId: string | undefined) =>
    busId ? placement?.buffers.find((b) => b.busId === busId) : undefined;
  const peers = peerGroups(graph, placement);
  const driver = driverP2p(snapshot);

  for (const n of graph.nodes) {
    const facts: Fact[] = [];
    const add = (label: string, value: string | null | undefined) => {
      if (value) facts.push({ label, value });
    };
    const link = uplink(n.id);
    const flow = link ? flows.get(link.id) : undefined;

    if (n.kind === 'gpu') {
      const g = gpuOf(snapshot, n);
      // A GPU inside the processor is in no slot. The sample is read more often than the graph
      const lanes = link?.kind === 'pcie' ? (g?.pcieWidth ?? link.widthCur ?? link.widthMax) : null;
      if (g?.hidden || g?.suspended) {
        out.set(n.id, {
          ...PLAIN,
          lanes,
          loadPct: null,
          fillPct: null,
          dim: true,
          headline: g.hidden ? 'hidden' : 'suspended',
          facts: [{ label: 'State', value: g.hidden ? 'Hidden in Settings' : 'Suspended, not read' }],
        });
        continue;
      }
      const buf = bufferOf(n.busId);
      const tank = g ? gpuTank(g, buf, judgedOn(graph, n.id, settled)) : null;
      const vram = g ? `${formatBytes(g.vramUsedBytes)} / ${formatBytes(g.vramTotalBytes)}` : null;
      const fill = g ? pct(g.vramUsedBytes, g.vramTotalBytes) : null;
      add('Utilization', formatPct(g?.utilPct));
      add('VRAM', vram);
      if (buf && buf.modelBytes > 0) add('Model', formatBytes(buf.modelBytes));
      if (buf && buf.kvBytes > 0) add('KV cache', formatBytes(buf.kvBytes));
      if (buf?.moeCacheBytes) add('MoE cache', formatBytes(buf.moeCacheBytes));
      if (buf && buf.computeBytes > 0) add('Compute buffers', formatBytes(buf.computeBytes));
      if (buf?.draftBytes) add('Draft model', formatBytes(buf.draftBytes));
      if (tank?.overheadBytes) add('Runtime overhead', formatBytes(tank.overheadBytes));
      if (tank && tank.spilledBytes > 0) add('Not in VRAM', `at least ${formatBytes(tank.spilledBytes)}`);
      if (tank?.otherBytes) add('Other VRAM', formatBytes(tank.otherBytes));
      if (g && g.procVramBytes > 0) {
        const held = formatBytes(g.procVramBytes);
        add('llama-server (VRAM)', g.procVramUpperBound ? `up to ${held}` : held);
      }
      if (g?.tempC != null) add('Temperature', `${fmt(g.tempC, 1)} °C`);
      if (g?.powerW != null) add('Power', `${fmt(g.powerW, 1)} W`);
      if (g?.memUtilPct != null) add('Memory controller', formatPct(g.memUtilPct));
      if (g?.fanPct != null) add('Fan', formatPct(g.fanPct));
      if (g?.powerLimitW != null) {
        const factory = g.powerDefaultLimitW;
        const lowered = factory != null && factory !== g.powerLimitW;
        add('Power limit', `${fmt(g.powerLimitW, 0)} W${lowered ? ` (factory ${fmt(factory, 0)} W)` : ''}`);
      }
      if (g?.clockGrMhz != null) add('Graphics clock', `${fmt(g.clockGrMhz, 0)} MHz`);
      if (g?.clockMemMhz != null) add('Memory clock', `${fmt(g.clockMemMhz, 0)} MHz`);
      // A GPU inside the processor is in no slot: what its sample reads is the processor's internal bridge
      if (link?.kind !== 'internal') {
        add('PCIe link', linkLabel(g?.pcieGen ?? link?.genCur, g?.pcieWidth ?? link?.widthCur));
      }
      if (flow?.fwdBps != null) add('Host → GPU', formatBps(flow.fwdBps));
      if (flow?.backBps != null) add('GPU → host', formatBps(flow.backBps));
      const group = peers.find((members) => members.includes(n));
      const others = group?.filter((x) => x !== n);
      if (group && others) {
        const states = others.map((other) => ({ other, state: pairP2p(placement, driver, n, other) }));
        const active = states.filter((s) => s.state === 'active').map((s) => s.other);
        if (active.length > 0) {
          add('Peer-to-peer', `active with ${active.map((x) => fullName(graph, x)).join(', ')}`);
          const short = shortNames(group);
          for (const other of active) {
            const name = short.get(other.id) ?? other.label;
            const theirs = flows.get(uplink(other.id)?.id ?? '');
            const sent = lesser(flow?.backBps, theirs?.fwdBps);
            const back = lesser(theirs?.backBps, flow?.fwdBps);
            if (sent !== null) add(`P2P → ${name}`, approx(sent));
            if (back !== null) add(`P2P ← ${name}`, approx(back));
            const capacity = pathMaxBps(graph, flows, n.id, other.id);
            if (capacity !== null) add(active.length > 1 ? `P2P path (${name})` : 'P2P path', upTo(capacity));
          }
        } else {
          add('Peer-to-peer', P2P_SHORT[states.every((s) => s.state === 'refused') ? 'unavailable' : 'requested']);
        }
      } else {
        // No launch concerns the card: what the driver would allow, a fact of the machine
        const asked = graph.nodes.flatMap((other) => {
          const status = other === n ? null : allowedBetween(driver, n, other);
          return status === null ? [] : [{ other, status }];
        });
        const allowed = asked.filter((a) => a.status === 'ok');
        if (allowed.length > 0) {
          add('Peer-to-peer', `allowed by the driver with ${allowed.map((a) => fullName(graph, a.other)).join(', ')}`);
        }
        for (const { other, status } of asked) {
          if (status !== 'ok') add(`No peer-to-peer with ${fullName(graph, other)}`, P2P_REASON[status]);
        }
      }
      out.set(n.id, {
        loadPct: g?.utilPct ?? null,
        fillPct: fill,
        fillLevel: levelOf(fill, FILL_WARN_PCT, FILL_CRIT_PCT),
        capacityBytes: g && g.vramTotalBytes > 0 ? g.vramTotalBytes : null,
        layers: tank?.layers ?? [],
        cores: [],
        dim: false,
        headline: g?.utilPct != null ? formatPct(g.utilPct) : '—',
        barPct: g?.utilPct ?? null,
        sub: vram,
        lanes,
        facts,
      });
    } else if (n.kind === 'cpu') {
      const sys = snapshot?.system ?? null;
      add('Load', formatPct(sys?.cpuPct));
      if (snapshot?.proc) add('llama-server', formatPct(snapshot.proc.cpuPct));
      if (sys?.freqMhz != null) add('Frequency', `${sys.freqMhz} MHz`);
      if (sys?.tempC != null) add('Temperature', `${fmt(sys.tempC, 1)} °C`);
      if (sys?.load) add('Load average', sys.load.map((x) => num(2).format(x)).join('  '));
      const cores = n.detail.physicalCores;
      const threads = n.detail.logicalThreads;
      if (cores != null && threads != null) add('Cores', `${cores} cores · ${threads} threads`);
      if (n.detail.numaNodes != null)
        add('NUMA', `${n.detail.numaNodes} ${plural(Number(n.detail.numaNodes), 'node')}`);
      out.set(n.id, {
        ...PLAIN,
        loadPct: sys?.cpuPct ?? null,
        fillPct: null,
        cores: sys?.corePct ?? [],
        dim: false,
        headline: sys ? formatPct(sys.cpuPct) : '—',
        barPct: sys?.cpuPct ?? null,
        facts,
      });
    } else if (n.kind === 'ram') {
      const mem = snapshot?.system?.mem ?? null;
      const used = mem ? mem.totalBytes - mem.availableBytes : null;
      const host = placement ? placementTotals(placement).hostModelBytes : 0;
      const bw = snapshot?.system?.memBw ?? null;
      const usage = mem && used !== null ? `${formatBytes(used)} / ${formatBytes(mem.totalBytes)}` : null;
      add('Used', usage);
      if (mem && mem.cachedBytes > 0) add('Cached', formatBytes(mem.cachedBytes));
      if (bw) add('Read', formatBps(bw.readBps));
      if (bw) add('Write', formatBps(bw.writeBps));
      if (snapshot?.proc?.dramBps != null) add('llama-server (DRAM)', formatBps(snapshot.proc.dramBps));
      if (snapshot?.proc) add('llama-server (RSS)', formatBytes(snapshot.proc.rssBytes));
      if (host > 0) add('Model in RAM', formatBytes(host));
      if (mem && mem.swapTotalBytes > 0)
        add('Swap', `${formatBytes(mem.swapUsedBytes)} / ${formatBytes(mem.swapTotalBytes)}`);
      const dimms = n.detail.dimms;
      const temp = n.detail.tempC;
      if (dimms != null) add('DIMMs', temp != null ? `${dimms} · ${fmt(Number(temp), 1)} °C` : String(dimms));
      if (!bw) add('Bandwidth', 'not measured (perf): the link shows CPU activity');
      const fill = mem && used !== null ? pct(used, mem.totalBytes) : null;
      // One layer: weights mapped from the disk are page cache, which “used” leaves out, so no model layer here.
      out.set(n.id, {
        ...PLAIN,
        loadPct: fill,
        fillPct: fill,
        fillLevel: levelOf(fill, FILL_WARN_PCT, FILL_CRIT_PCT),
        capacityBytes: mem && mem.totalBytes > 0 ? mem.totalBytes : null,
        layers: fill !== null && used !== null ? [{ kind: 'used', pct: fill, bytes: used }] : [],
        dim: false,
        headline: usage ?? '—',
        facts,
      });
    } else if (n.kind === 'nvme') {
      const read = flow?.backBps ?? null;
      const write = flow?.fwdBps ?? null;
      const total = read === null && write === null ? null : (read ?? 0) + (write ?? 0);
      add('Read', read !== null ? formatBps(read) : null);
      add('Write', write !== null ? formatBps(write) : null);
      if (n.detail.sizeBytes != null) add('Capacity', formatBytes(Number(n.detail.sizeBytes)));
      add('PCIe link', linkLabel(link?.genCur, link?.widthCur));
      if (snapshot?.disk?.model?.disk === n.block) add('Role', 'Model disk');
      // No figure under the name: the link's badge carries the drive's throughput.
      out.set(n.id, {
        ...PLAIN,
        loadPct: total !== null && flow?.capacityBps ? pct(total, flow.capacityBps) : null,
        fillPct: null,
        dim: false,
        headline: null,
        facts,
      });
    } else {
      const kids = graph.links.filter((l) => l.from === n.id).length;
      const cur = linkLabel(link?.genCur, link?.widthCur);
      add('CPU link', cur && link ? `${cur} (max ${linkLabel(link.genMax, link.widthMax) ?? '—'})` : null);
      add('Devices', String(kids));
      out.set(n.id, { ...PLAIN, loadPct: null, fillPct: null, dim: false, headline: cur ?? '—', facts });
    }
  }
  return out;
}

/**
 * The current state of each PCIe link, by link id (“Gen4 x8”): what tells a link that trained below what it can do. A
 * GPU's sample wins over the graph, read less often; a link whose state is unknown has no entry.
 */
export function linkSpecs(graph: TopologyGraph, snapshot: Snapshot | null): Map<string, string> {
  const out = new Map<string, string>();
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const l of graph.links) {
    if (l.kind !== 'pcie') continue;
    const to = byId.get(l.to);
    const g = to?.kind === 'gpu' ? gpuOf(snapshot, to) : undefined;
    const label = linkLabel(g?.pcieGen ?? l.genCur, g?.pcieWidth ?? l.widthCur);
    if (label) out.set(l.id, label);
  }
  return out;
}

/** What the detail panel shows. */
export interface NodeDetail {
  node: TopologyNode;
  live: NodeLive;
}

/** The selected block and its figures; null without a selection, or once the block is no longer in the graph. */
export function detailOf(graph: TopologyGraph, live: Map<string, NodeLive>, id: string | null): NodeDetail | null {
  const node = id === null ? undefined : graph.nodes.find((n) => n.id === id);
  const figures = node ? live.get(node.id) : undefined;
  return node && figures ? { node, live: figures } : null;
}

/** What the driver allows from a card to another (`GpuSample.p2p`), by `<bus address>><bus address>`. */
export type DriverP2p = ReadonlyMap<string, GpuP2pStatus>;

const NO_DRIVER: DriverP2p = new Map();

/**
 * The driver's answers of a snapshot, every card and direction. They are facts of the machine, the same from one
 * snapshot to the next: compared entry by entry, the map keeps what is drawn from it stable.
 */
export function driverP2p(snapshot: Snapshot | null): Map<string, GpuP2pStatus> {
  const out = new Map<string, GpuP2pStatus>();
  for (const g of snapshot?.allGpus ?? []) {
    for (const peer of g.p2p ?? []) out.set(`${g.busId}>${peer.busId}`, peer.status);
  }
  return out;
}

/**
 * Peer-to-peer between two cards, both ways: `ok`, else what stands in the way of one of them; null when the driver
 * did not answer for both (no NVML, a card that is not NVIDIA's, hidden or alone).
 */
function allowedBetween(driver: DriverP2p, a: TopologyNode, b: TopologyNode): GpuP2pStatus | null {
  if (!a.busId || !b.busId) return null;
  const there = driver.get(`${a.busId}>${b.busId}`);
  const back = driver.get(`${b.busId}>${a.busId}`);
  if (there !== undefined && there !== 'ok') return there;
  if (back !== undefined && back !== 'ok') return back;
  return there === 'ok' && back === 'ok' ? 'ok' : null;
}

/** Why the driver refuses peer-to-peer between two cards. */
const P2P_REASON: Record<Exclude<GpuP2pStatus, 'ok'>, string> = {
  chipset: 'chipset not supported',
  gpu: 'card not supported',
  topology: 'PCI topology not supported',
  disabled: 'disabled in the driver',
  unsupported: 'not supported',
  unknown: 'no reason given',
};

/**
 * Peer-to-peer between two cards of a launch that requested it or whose NCCL reports it:
 * - what NCCL logged comes first: it saw its channels go from GPU to GPU, or through host memory;
 * - a launch that only requested it stands on the driver's answer for the pair. llama.cpp enables peer access on
 *   every pair CUDA lets it (`cudaDeviceCanAccessPeer`), so a pair the driver allows uses it, and a pair it refuses
 *   exchanges through host memory;
 * - without that answer, it stays requested.
 */
function pairP2p(
  placement: ModelPlacement | null,
  driver: DriverP2p,
  a: TopologyNode,
  b: TopologyNode,
): 'active' | 'requested' | 'refused' {
  if (placement?.p2p === 'active') return 'active';
  if (placement?.p2p === 'unavailable') return 'refused';
  const allowed = allowedBetween(driver, a, b);
  if (allowed === null) return 'requested';
  return allowed === 'ok' ? 'active' : 'refused';
}

/** A direct GPU-to-GPU connection (peer-to-peer): not a PCIe link of the graph; its traffic is estimated (see PeerFlow). */
export interface PeerLink {
  id: string;
  from: string;
  to: string;
  /** NCCL reports it in use; otherwise it is only requested by the launch, and may not be effective. */
  confirmed: boolean;
}

/** Backends that GGML_CUDA_P2P reaches: llama.cpp's CUDA code, which the ROCm backend shares. */
const P2P_BACKEND = /^(CUDA|ROCm)\d+$/;

/**
 * GPUs concerned by peer-to-peer, per backend: those holding the model when the launch requested it or NCCL reports
 * it, by bus address. A backend with a single card has no one to talk to.
 */
function peerGroups(graph: TopologyGraph, placement: ModelPlacement | null): TopologyNode[][] {
  if (!placement?.p2p) return [];
  const groups = new Map<string, TopologyNode[]>();
  for (const n of graph.nodes) {
    if (n.kind !== 'gpu' || !n.busId) continue;
    const device = placement.buffers.find((b) => b.busId === n.busId)?.device;
    const backend = device ? P2P_BACKEND.exec(device)?.[1] : undefined;
    if (!backend) continue;
    const group = groups.get(backend) ?? [];
    group.push(n);
    groups.set(backend, group);
  }
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.toSorted((a, b) => (a.busId ?? '').localeCompare(b.busId ?? '')));
}

/**
 * Peer-to-peer links to draw: each group as a chain of neighbors (every pair exchanges, one line says it). None
 * between two cards the driver refuses it to: they then exchange through host memory, a link between them would be
 * false. `driver`: the driver's answers (`driverP2p`), which confirm a link the launch only requested.
 */
export function peerLinks(
  graph: TopologyGraph,
  placement: ModelPlacement | null,
  driver: DriverP2p = NO_DRIVER,
): PeerLink[] {
  return peerGroups(graph, placement).flatMap((group) =>
    group.slice(1).flatMap((to, i) => {
      const from = group[i]!;
      const state = pairP2p(placement, driver, from, to);
      if (state === 'refused') return [];
      return [{ id: `p2p:${from.id}:${to.id}`, from: from.id, to: to.id, confirmed: state === 'active' }];
    }),
  );
}

/**
 * What two cards in peer-to-peer exchange, and how much they could. No counter is per pair of cards (NVML counts what
 * each card receives and sends over its link, whoever is at the other end): a direction is at most what one card sends
 * and the other receives, the traffic of each with the host included.
 */
export interface PeerFlow {
  /** Estimated bytes/s from the link's `from` card to its `to` card; null without both cards' counters. */
  fwdBps: number | null;
  /** Estimated bytes/s from the `to` card to the `from` card. */
  backBps: number | null;
  /**
   * Capacity per direction of the path between the two cards (bytes/s): its slowest PCIe link, at the most that link
   * trains at. Not its current state: a link at rest drops to Gen1 and comes back with the traffic. Null = unknown.
   */
  capacityBps: number | null;
}

const lesser = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? null : Math.min(a, b);
const approx = (bps: number) => `≈ ${formatBps(bps)}`;
const upTo = (bps: number) => `up to ${formatBps(bps)}`;

/** The links from a block up to the root of the graph, nearest first. */
function uplinks(graph: TopologyGraph, id: string): TopologyLink[] {
  const chain: TopologyLink[] = [];
  let at = id;
  for (;;) {
    const link = graph.links.find((l) => l.to === at);
    if (!link || chain.includes(link)) return chain;
    chain.push(link);
    at = link.from;
  }
}

/** The most the path between two blocks carries per direction: the slowest of the links only one of them is behind. */
function pathMaxBps(graph: TopologyGraph, flows: Map<string, LinkFlow>, a: string, b: string): number | null {
  const [up, other] = [uplinks(graph, a), uplinks(graph, b)];
  const path = [...up.filter((l) => !other.includes(l)), ...other.filter((l) => !up.includes(l))];
  const known = path.flatMap((l) => flows.get(l.id)?.maxBps ?? []);
  return known.length === 0 ? null : Math.min(...known);
}

/**
 * The estimated traffic and the capacity of each peer-to-peer link in use, by link id. None for a link that is only
 * requested: nothing says its cards do not exchange through the host.
 */
export function peerFlows(
  graph: TopologyGraph,
  peers: readonly PeerLink[],
  flows: Map<string, LinkFlow>,
): Map<string, PeerFlow> {
  const out = new Map<string, PeerFlow>();
  const flowOf = (id: string) => flows.get(graph.links.find((l) => l.to === id)?.id ?? '');
  for (const peer of peers) {
    if (!peer.confirmed) continue;
    const [from, to] = [flowOf(peer.from), flowOf(peer.to)];
    out.set(peer.id, {
      // On a card's link, “back” is what the card sends and “forward” what it receives
      fwdBps: lesser(from?.backBps, to?.fwdBps),
      backBps: lesser(to?.backBps, from?.fwdBps),
      capacityBps: pathMaxBps(graph, flows, peer.from, peer.to),
    });
  }
  return out;
}

/**
 * Names short enough for a label, by block id: the words the cards' names start with in common are left out
 * (“GeForce RTX 5070 Ti” and “GeForce RTX 5060 Ti” are “5070 Ti” and “5060 Ti”). Cards that this does not tell apart
 * go by their bus address.
 */
function shortNames(nodes: readonly TopologyNode[]): Map<string, string> {
  const words = nodes.map((n) => n.label.split(/\s+/));
  let common = 0;
  while (words.every((w) => w.length > common && w[common] === words[0]![common])) common++;
  const names = words.map((w) => w.slice(common).join(' '));
  const distinct = names.every((name, i) => name !== '' && names.indexOf(name) === i);
  return new Map(nodes.map((n, i) => [n.id, distinct ? names[i]! : (n.busId?.replace(/^0000:/, '') ?? n.label)]));
}

export interface PeerBadge {
  title: string;
  /** The capacity of the path between the two cards, in words; null when unknown or not in use. */
  capacity: string | null;
  /** One line per estimated direction, named after the card it reaches; none while the traffic is not worth showing. */
  lines: Fact[];
}

/** What the label of a peer-to-peer link says. `flow`: its entry of `peerFlows`, when it has one. */
export function peerBadge(graph: TopologyGraph, peer: PeerLink, flow: PeerFlow | undefined, busy: boolean): PeerBadge {
  if (!peer.confirmed) return { title: 'P2P requested', capacity: null, lines: [] };
  const capacity = flow?.capacityBps == null ? null : upTo(flow.capacityBps);
  if (!flow || !linkShown(flow, busy)) return { title: 'P2P', capacity, lines: [] };
  const ends = graph.nodes.filter((n) => n.id === peer.from || n.id === peer.to);
  const short = shortNames(ends);
  const line = (to: string, bps: number | null): Fact[] =>
    bps === null ? [] : [{ label: `→ ${short.get(to) ?? to}`, value: approx(bps) }];
  return { title: 'P2P', capacity, lines: [...line(peer.to, flow.fwdBps), ...line(peer.from, flow.backBps)] };
}

/** Peer-to-peer of a GPU in its details, when it is not in use (one short line: the Model card says more). */
const P2P_SHORT = {
  active: 'active',
  requested: 'requested, not confirmed',
  unavailable: 'refused by the driver',
} as const;

/**
 * What is known of peer-to-peer, in words; null when it is neither requested nor reported. The logs come first; for
 * a launch that only requested it, the driver's answers (`driver`) for the cards that hold the model.
 */
export function p2pSummary(
  placement: ModelPlacement | null,
  graph: TopologyGraph | null = null,
  driver: DriverP2p = NO_DRIVER,
): string | null {
  if (placement?.p2p === 'active') return 'active';
  if (placement?.p2p === 'unavailable') return 'requested, refused by the driver (through host memory)';
  if (placement?.p2p !== 'requested') return null;
  const answers = (graph ? peerGroups(graph, placement) : []).flatMap((group) =>
    group.flatMap((a, i) => group.slice(i + 1).map((b) => allowedBetween(driver, a, b))),
  );
  const refusal = answers.find((a) => a !== null && a !== 'ok');
  if (refusal) {
    const where = answers.includes('ok') ? ' between some of the cards' : '';
    return `requested, refused by the driver${where} (${P2P_REASON[refusal]}; through host memory)`;
  }
  if (answers.length > 0 && answers.every((a) => a === 'ok')) return 'active (requested, and the driver allows it)';
  return 'requested, not confirmed';
}

const TONES: Tone[] = ['blue', 'teal', 'amber', 'rose'];

/** Data tone of each GPU, by position in the graph (fixed order, see design-system). */
export function gpuTones(graph: TopologyGraph): Map<string, Tone> {
  const out = new Map<string, Tone>();
  let i = 0;
  for (const n of graph.nodes) if (n.kind === 'gpu') out.set(n.id, TONES[i++ % TONES.length]!);
  return out;
}

export interface PlacementSlice {
  label: string;
  bytes: number;
  /** Graph node hosting these bytes (GPU by busId, `ram` for the host); null if unknown. */
  nodeId: string | null;
}

/** Model split, GPUs in graph order then the host; empty without a placement. */
export function placementSeries(graph: TopologyGraph, placement: ModelPlacement | null): PlacementSlice[] {
  if (!placement) return [];
  const gpus = graph.nodes.filter((n) => n.kind === 'gpu');
  const order = (b: { busId: string | null }) => {
    const i = gpus.findIndex((n) => n.busId === b.busId);
    return i < 0 ? gpus.length : i;
  };
  const slices: PlacementSlice[] = placement.buffers
    .filter((b) => !hostDevice(b.device) && b.modelBytes > 0)
    .toSorted((a, b) => order(a) - order(b))
    .map((b) => ({ label: b.device, bytes: b.modelBytes, nodeId: gpus.find((n) => n.busId === b.busId)?.id ?? null }));
  const host = placementTotals(placement).hostModelBytes;
  if (host > 0) slices.push({ label: 'Host (RAM)', bytes: host, nodeId: 'ram' });
  return slices;
}
