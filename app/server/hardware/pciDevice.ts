import type { TopologyNode } from '@llama-webui/shared';
import { String as Str } from 'effect';

const VENDORS: Readonly<Record<string, NonNullable<TopologyNode['vendor']>>> = {
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
};

/** The maker of a PCI device, from its `vendor` file in sysfs; `other` for one the app does not know, or no file. */
export const vendorOf = (id: string | null): NonNullable<TopologyNode['vendor']> =>
  VENDORS[Str.toLowerCase(id ?? '')] ?? 'other';

/** Whether the `class` file of a PCI device is a display controller's (0x03), 3D controllers included. */
export const isGpuClass = (cls: string | null): boolean => Str.startsWith('0x03')(Str.toLowerCase(cls ?? ''));
