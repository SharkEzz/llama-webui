import type { CpuInfo, TopologyGraph, TopologyLink, TopologyNode } from '@llama-webui/shared';
import {
  Array as Arr,
  Clock,
  Effect,
  FileSystem,
  HashSet,
  Number as Num,
  Option,
  Order,
  Path,
  String as Str,
} from 'effect';
import { physicalDisks } from '../collectors/disk.ts';
import { readTrimmed } from '../collectors/read.ts';
import { parseMeminfo } from '../collectors/system.ts';
import { readCpuInfo } from './cpu.ts';
import { isGpuClass, vendorOf } from './pciDevice.ts';
import { isHostBridge, readLinkCurrent, readLinkMax, readNum, slotLink } from './pcieLink.ts';
import { displayName, PciIds } from './PciIds.ts';
import { chipsetLabel, cpuLabel } from './pciLabels.ts';

/*
 * The machine's PCIe topology, read from sysfs (never lspci: it wakes up suspended cards).
 */

export { findPciIdsEntry } from './PciIds.ts';
export { isHostBridge, minKnown, parseLinkSpeed, readNum, saneLinkWidth, slotLink } from './pcieLink.ts';
export { chipsetLabel, cpuLabel } from './pciLabels.ts';

/** The `vendor` and `device` ids of a device directory (cached attributes, read without waking the card up). */
const idsOf = Effect.fnUntraced(function* (dir: string) {
  const path = yield* Path.Path;
  const [vendor, device] = yield* Effect.all([
    readTrimmed(path.join(dir, 'vendor')),
    readTrimmed(path.join(dir, 'device')),
  ]);
  return vendor === null || device === null ? Option.none() : Option.some({ vendor, device });
});

/** The pci.ids entry of the device at `dir`, or none. */
const entryAt = Effect.fnUntraced(function* (dir: string) {
  const ids = yield* PciIds;
  const found = yield* idsOf(dir);
  if (Option.isNone(found)) return Option.none<string>();
  return yield* ids.entry(found.value.vendor, found.value.device);
});

/** The name of the device at `dir` in pci.ids, `fallback` when it has none. */
const nameAt = Effect.fnUntraced(function* (dir: string, fallback: string) {
  const ids = yield* PciIds;
  const found = yield* idsOf(dir);
  if (Option.isNone(found)) return fallback;
  const name = yield* ids.name(found.value.vendor, found.value.device);
  return Option.getOrElse(name, () => fallback);
});

/**
 * The first bridge below a root port is the chipset if it comes from the platform vendor (the root port's:
 * AMD for Promontory, X570 and 600 Series). A switch from another vendor (PLX/Broadcom, ASMedia, Microchip: NVMe
 * card, riser) is not a chipset: its devices stay attached to the CPU. Thunderbolt and USB4, from the same vendor
 * as the root port on Intel, aren't either: the kernel marks what sits below an external port “removable”,
 * and the full pci.ids name says so.
 */
const isChipset = Effect.fnUntraced(function* (up: string, root: string, entry: Option.Option<string>) {
  const path = yield* Path.Path;
  const [upVendor, rootVendor, removable] = yield* Effect.all([
    readTrimmed(path.join(up, 'vendor')),
    readTrimmed(path.join(root, 'vendor')),
    readTrimmed(path.join(up, 'removable')),
  ]);
  if (upVendor === null || upVendor !== rootVendor) return false;
  return removable !== 'removable' && !/thunderbolt|usb4/i.test(Option.getOrElse(entry, () => ''));
});

/** PCIe link `from → to` whose downstream side is `linkPath` and upstream port `portPath`; no link attributes: internal. */
const pcieLink = Effect.fnUntraced(function* (
  id: string,
  from: string,
  to: string,
  linkPath: string,
  portPath: string | null,
) {
  const [max, cur] = yield* Effect.all([readLinkMax(linkPath, portPath), readLinkCurrent(linkPath)], {
    concurrency: 'unbounded',
  });
  return {
    id,
    from,
    to,
    kind: max.gen === null && cur.gen === null ? 'internal' : 'pcie',
    genMax: max.gen,
    widthMax: max.width,
    genCur: cur.gen,
    widthCur: cur.width,
  } satisfies TopologyLink;
});

/**
 * Whether the GPU `busId`, right under the root port `root`, is inside the processor. Its bridge is no slot, yet on
 * a Ryzen it reports a link as one does (Gen4 x16): the link attributes do not tell. What does is the company the
 * GPU keeps: it shares its PCI device with functions of the root port's vendor (the processor's security processor,
 * its USB controllers), which is not its own (`0x1002` for the Radeon, `0x1022` for the rest). Every function of a
 * card in a slot is the card vendor's.
 */
const isIntegrated = Effect.fnUntraced(function* (options: {
  readonly devicesDir: string;
  readonly busIds: ReadonlyArray<string>;
  readonly busId: string;
  readonly vendor: string | null;
  readonly root: string;
}) {
  const path = yield* Path.Path;
  const rootVendor = yield* readTrimmed(path.join(options.root, 'vendor'));
  if (rootVendor === null || rootVendor === options.vendor) return false;
  // `0000:0d:00.` of `0000:0d:00.0`: what the functions of one device share
  const device = /^.+\./.exec(options.busId)?.[0];
  if (device === undefined) return false;
  const others = Arr.filter(options.busIds, (id) => id !== options.busId && Str.startsWith(device)(id));
  const vendors = yield* Effect.forEach(others, (id) => readTrimmed(path.join(options.devicesDir, id, 'vendor')));
  return Arr.contains(vendors, rootVendor);
});

interface BlockDev {
  readonly block: string;
  /** Real directory of the controller (`…/0000:02:00.0/nvme/nvme0`). */
  readonly ctrlPath: string;
  readonly model: string | null;
  readonly sizeBytes: number | null;
}

const blockDevices = Effect.fnUntraced(function* (sysRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(sysRoot, 'block');
  const disks = yield* physicalDisks(dir);
  const found = yield* Effect.forEach(disks, (block) =>
    Effect.gen(function* () {
      const device = yield* fs.realPath(path.join(dir, block, 'device')).pipe(Effect.option);
      if (Option.isNone(device)) return Option.none<BlockDev>();
      // Under native multipath the device is the NVMe subsystem, which is on no bus: its first controller is.
      const inside = yield* fs.readDirectory(device.value).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const controller = Arr.findFirst(Arr.sort(inside, Order.String), (name) => /^nvme\d+$/.test(name));
      const ctrlPath = Option.isNone(controller)
        ? device
        : yield* fs.realPath(path.join(device.value, controller.value)).pipe(Effect.option);
      if (Option.isNone(ctrlPath)) return Option.none<BlockDev>();
      const sectors = yield* readNum(path.join(dir, block, 'size'));
      return Option.some({
        block,
        ctrlPath: ctrlPath.value,
        model: yield* readTrimmed(path.join(ctrlPath.value, 'model')),
        sizeBytes: sectors === null ? null : sectors * 512,
      });
    }),
  );
  return Arr.getSomes(found);
});

const ramNode = Effect.fnUntraced(function* (sysRoot: string, procRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const meminfo = yield* readTrimmed(path.join(procRoot, 'meminfo'));
  const mem = parseMeminfo(meminfo ?? '');
  const hwmon = path.join(sysRoot, 'class', 'hwmon');
  const entries = yield* fs.readDirectory(hwmon).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const readings = yield* Effect.forEach(entries, (entry) =>
    Effect.gen(function* () {
      if ((yield* readTrimmed(path.join(hwmon, entry, 'name'))) !== 'spd5118') return null;
      const t = yield* readNum(path.join(hwmon, entry, 'temp1_input'));
      return t === null ? null : t / 1000;
    }),
  );
  const temps = Arr.filter(readings, (t): t is number => t !== null);
  return {
    id: 'ram',
    kind: 'ram',
    label: 'Memory',
    detail: {
      totalBytes: mem?.totalBytes ?? null,
      dimms: temps.length > 0 ? temps.length : null,
      tempC: Arr.isReadonlyArrayNonEmpty(temps) ? Arr.max(temps, Num.Order) : null,
    },
  } satisfies TopologyNode;
});

/**
 * Hardware graph: CPU, memory, then each GPU (class 0x03) and NVMe controller (0x0108) with its link to the CPU,
 * directly (root port) or through a chipset node (bridges between the root port and the card that aren't the card's
 * own). A GPU inside the processor has an `internal` link, without figures. Any failed read degrades to unknown: at
 * worst the graph holds only the CPU and memory.
 *
 * `cpu` gives the CPU (the server's cached `CpuInfo`, read once); without it, `cpuinfo` is read under `procRoot`.
 */
export const readPciTopology = Effect.fn('pci.readPciTopology')(function* (
  options: { readonly sysRoot?: string; readonly procRoot?: string; readonly cpu?: Effect.Effect<CpuInfo> } = {},
): Effect.fn.Return<TopologyGraph, never, FileSystem.FileSystem | Path.Path | PciIds> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sysRoot = options.sysRoot ?? '/sys';
  const procRoot = options.procRoot ?? '/proc';
  const cpu = yield* options.cpu ?? readCpuInfo({ procRoot, sysRoot });
  const nodes: Array<TopologyNode> = [
    {
      id: 'cpu',
      kind: 'cpu',
      label: cpuLabel(cpu.model),
      detail: {
        model: cpu.model === '' ? null : cpu.model,
        physicalCores: cpu.physicalCores,
        logicalThreads: cpu.logicalThreads,
        numaNodes: cpu.numaNodes,
      },
    },
    yield* ramNode(sysRoot, procRoot),
  ];
  const links: Array<TopologyLink> = [
    {
      id: 'cpu-ram',
      from: 'cpu',
      to: 'ram',
      kind: 'memory',
      genMax: null,
      widthMax: null,
      genCur: null,
      widthCur: null,
    },
  ];

  const devicesDir = path.join(sysRoot, 'bus', 'pci', 'devices');
  const listed = yield* fs.readDirectory(devicesDir).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const busIds = Arr.sort(listed, Order.String);
  const blocks = yield* blockDevices(sysRoot);
  let chipsets = HashSet.empty<string>();

  for (const busId of busIds) {
    const cls = (yield* readTrimmed(path.join(devicesDir, busId, 'class'))) ?? '';
    const kind = isGpuClass(cls) ? 'gpu' : Str.startsWith('0x0108')(cls) ? 'nvme' : null;
    if (kind === null) continue;
    const real = yield* fs.realPath(path.join(devicesDir, busId)).pipe(Effect.option);
    if (Option.isNone(real)) continue;
    const devicePath = real.value;
    const vendorId = yield* readTrimmed(path.join(devicePath, 'vendor'));

    // Bridges from the root port down to the device's parent.
    const chain: Array<string> = [];
    let p = path.dirname(devicePath);
    while (!isHostBridge(p) && p !== path.dirname(p)) {
      chain.unshift(p);
      p = path.dirname(p);
    }
    if (!isHostBridge(p)) continue;

    const { linkPath, portPath } = yield* slotLink({ devicePath, vendor: vendorId ?? '' });
    const cardStart = linkPath === devicePath ? chain.length : chain.indexOf(linkPath);
    const between = chain.slice(1, cardStart);
    let from = 'cpu';
    const up = between[0];
    const root = chain[0];
    if (up !== undefined && root !== undefined) {
      const upId = path.basename(up);
      const entry = yield* entryAt(path.join(devicesDir, upId));
      if (yield* isChipset(up, root, entry)) {
        from = `chipset:${upId}`;
        if (!HashSet.has(chipsets, from)) {
          chipsets = HashSet.add(chipsets, from);
          const label = entry.pipe(Option.match({ onNone: () => null, onSome: displayName }), chipsetLabel);
          nodes.push({ id: from, kind: 'chipset', label, busId: upId, detail: {} });
          const uplink = yield* pcieLink(`cpu-${from}`, 'cpu', from, up, root);
          links.push(uplink);
        }
      }
    }

    const id = `pci:${busId}`;
    const vendor = vendorOf(vendorId);
    if (kind === 'gpu') {
      nodes.push({
        id,
        kind,
        label: yield* nameAt(path.join(devicesDir, busId), `GPU ${busId}`),
        busId,
        vendor,
        detail: {},
      });
    } else {
      const blk = Arr.findFirst(blocks, (b) => Str.startsWith(`${devicePath}/`)(b.ctrlPath));
      const model = blk.pipe(
        Option.flatMapNullishOr((b) => b.model),
        Option.getOrNull,
      );
      nodes.push({
        id,
        kind,
        label: model !== null && model !== '' ? model : yield* nameAt(path.join(devicesDir, busId), `NVMe ${busId}`),
        busId,
        vendor,
        ...(Option.isSome(blk) ? { block: blk.value.block } : {}),
        detail: { sizeBytes: Option.isSome(blk) ? blk.value.sizeBytes : null },
      });
    }
    const integrated =
      kind === 'gpu' &&
      root !== undefined &&
      chain.length === 1 &&
      (yield* isIntegrated({ devicesDir, busIds, busId, vendor: vendorId, root }));
    const link = yield* pcieLink(`${from}-${id}`, from, id, linkPath, portPath ?? null);
    links.push(
      integrated ? { ...link, kind: 'internal', genMax: null, widthMax: null, genCur: null, widthCur: null } : link,
    );
  }
  const at = yield* Clock.currentTimeMillis;
  return { nodes, links, at };
});
