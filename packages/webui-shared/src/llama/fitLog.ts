/**
 * How a launch of llama-server split its model, read from its log at verbosity 4: the devices, and what its own `--fit`
 * decided (common/fit.cpp). When a model does
 * not fit as asked, it gives each device a number of layers, and moves the feed-forward tensors of the last ones to the
 * next device or to RAM. The log does not print the resulting `-ot` rules, but it gives what they are made from.
 */

/** The tensors `rule` matches are on `device`, a ggml name (`CUDA1`, `CPU`). */
export interface TensorRule {
  pattern: string;
  device: string;
}

const FITTED = /common_params_fit_impl: +- (\S+) \(.*\) *: +(\d+) layers(?: \( *(\d+) overflowing\))?,/;
const FRACTION =
  /common_params_fit_impl: set ngl_per_device\[(\d+)\]\.\(n_layer, n_part, overflow_type\)=\(\d+, \d+, (ATTN|UP|GATE)\)/;
/**
 * The first pass of a MoE model: every layer with its experts in RAM, but for the output on the last device. The fit ends
 * there when these layers alone do not all fit, and says nothing of the experts.
 */
const DENSE_ONLY = 'filling dense-only layers back-to-front';
const DENSE_TO_FULL = 'converting dense-only layers to full layers';
/** `--moe-cache-fit` kept every expert in RAM, as `-cmoe` does (`common_moe_cache_fit`, before `--fit`). */
const MOE_CACHE_FIT = 'same as: -cmoe --moe-cache-mib';
const MOE_CACHE_PICKED = /common_moe_cache_fit: same as: (.*--moe-cache-mib .*)$/;
/** The lines `--fit` starts and ends with, whatever it decides: between them, the log is that of its trial loads. */
export const FIT_START = 'fitting params to device memory ...';
const FIT_FAILED = 'common_fit_params: failed to fit params';
export const FIT_DONE = 'common_fit_params: fitting params to free memory took';
/** A device the model is loaded on: its ggml name, and its PCI address when the backend knows it. */
export const USING_DEVICE = /using device (\S+) \((?:.*\) \(([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])\))?/i;
/** The layers offloaded, then those the model has (its output counts as one). */
export const LAYERS_OFFLOADED = /offloaded (\d+)\/(\d+) layers to GPU/;
const CONTEXT_SIZE = /llama_context: n_ctx +=\s*(\d+)/;
const HOST = 'CPU';

/** What a layer that only partly fits leaves out (`get_overflow_pattern`), by what it keeps. */
const FRACTIONS: Readonly<Record<string, string>> = {
  ATTN: 'ffn_(gate|up|gate_up|down).*',
  UP: 'ffn_(gate|gate_up|down).*',
  GATE: 'ffn_down.*',
};
const EXPERTS = 'ffn_(up|down|gate_up|gate)_(ch|)exps';

/**
 * The arguments `--moe-cache-fit` picked, when `line` is the one that ends its report: the sizes of the cache, the load
 * mode, the threads and the batches, with `-cmoe` when it also chose where the experts go. They give the same launch
 * without `--moe-cache-fit`. null for any other line; there is none when the model fits without a cache.
 */
export function pickedMoeCache(line: string): string[] | null {
  const picked = MOE_CACHE_PICKED.exec(line);
  return picked === null ? null : picked[1]!.trim().split(/\s+/);
}

/** Where a launch put the layers, as far as its log says beside the sizes of the buffers. */
export interface LaunchLayout {
  /** The devices the model is split over, in the order of the split. */
  devices: string[];
  /**
   * The tensors `--fit` and `--moe-cache-fit` moved off the device of their layer, as `-ot` rules; none when they changed
   * nothing or failed.
   */
  rules: TensorRule[];
  /** The context it opened, which `--fit` lowers when none is asked for; null when the log does not say it. */
  ctx: number | null;
}

/** The layout of the main model, from the lines of one launch (a draft model loads after it). */
export const launchLayout = (lines: readonly string[]): LaunchLayout => ({
  ...splitOf(lines),
  ctx: contextOf(lines),
});

/** The size of the first context opened once `--fit` is done: the main model's (an MTP or a draft opens its own next). */
function contextOf(lines: readonly string[]): number | null {
  let fitting = false;
  for (const line of lines) {
    if (line.includes(FIT_START)) fitting = true;
    else if (line.includes(FIT_DONE)) fitting = false;
    const size = fitting ? null : CONTEXT_SIZE.exec(line);
    if (size !== null) return Number(size[1]);
  }
  return null;
}

function splitOf(lines: readonly string[]): Omit<LaunchLayout, 'ctx'> {
  let fitted = new Map<string, { layers: number; partial: number }>();
  let fractions = new Map<number, string>();
  let devices = new Set<string>();
  let fitting = false;
  let denseOnly = false;
  let moeInRam = false;
  for (const line of lines) {
    if (line.includes(FIT_START)) fitting = true;
    if (line.includes(FIT_FAILED)) {
      fitted = new Map();
      fractions = new Map();
      denseOnly = false;
    }
    if (line.includes(MOE_CACHE_FIT)) moeInRam = true;
    if (line.includes(DENSE_ONLY)) denseOnly = true;
    if (line.includes(DENSE_TO_FULL)) denseOnly = false;
    if (line.includes(FIT_DONE)) {
      // At -lv 5, the probes of the fit list the devices too.
      fitting = false;
      devices = new Set();
    }
    const device = FITTED.exec(line);
    if (device !== null) {
      fitted.set(device[1]!, { layers: Number(device[2]), partial: Number(device[3] ?? 0) });
      continue;
    }
    const fraction = FRACTION.exec(line);
    if (fraction !== null) {
      fractions.set(Number(fraction[1]), fraction[2]!);
      continue;
    }
    const using = USING_DEVICE.exec(line);
    if (using !== null) {
      devices.add(using[1]!);
      continue;
    }
    const offloaded = fitting ? null : LAYERS_OFFLOADED.exec(line);
    if (offloaded !== null) {
      const moeRules = moeInRam ? [{ pattern: EXPERTS, device: HOST }] : [];
      const first = Number(offloaded[2]) - Number(offloaded[1]);
      // The fit starts with the last device: its lines are not in the order of the split.
      const split = [...devices].map((name, id) => {
        const { layers, partial } = fitted.get(name) ?? { layers: 0, partial: 0 };
        const dense = id < devices.size - 1 ? layers : Math.max(0, layers - 1);
        return { name, layers, partial: denseOnly ? dense : partial };
      });
      return { devices: [...devices], rules: [...moeRules, ...rulesOf(split, fractions, first)] };
    }
  }
  return { devices: [...devices], rules: [] };
}

/** As `set_ngl_tensor_split_tbo` lays them out: from the first offloaded layer, the partial ones end each device's. */
function rulesOf(
  devices: readonly { name: string; layers: number; partial: number }[],
  fractions: ReadonlyMap<number, string>,
  first: number,
): TensorRule[] {
  const rules: TensorRule[] = [];
  let layer = first;
  devices.forEach(({ layers, partial }, id) => {
    layer += layers - partial;
    for (let i = 0; i < partial; i++, layer++) {
      const kept = i === 0 ? FRACTIONS[fractions.get(id) ?? ''] : undefined;
      const next = kept === undefined ? undefined : devices[id + 1];
      rules.push({ pattern: `blk\\.${layer}\\.${kept ?? EXPERTS}`, device: next?.name ?? HOST });
    }
  });
  return rules;
}
