import type { Stage1Context } from '@llama-webui/presets';
import { deviceRole, MiB, type TuningHardware } from '@llama-webui/shared';
import { Array as Arr } from 'effect';
import { VERSION } from '../config/AppInfo.ts';
import type { ModelInfo } from '../models/gguf.ts';
import { EXPERTS } from '../models/sizes.ts';
import { budgetBytes } from './memory.ts';
import type { SoftwareInfo } from './software.ts';

/**
 * What a preset reads before the estimate: the devices with their role and budget, the CPU, the RAM, the model, and
 * the configured llama.cpp with the version of llama-webui.
 */
export const presetContext = (o: {
  readonly hw: TuningHardware;
  readonly model: ModelInfo;
  readonly software: SoftwareInfo;
}): Stage1Context => {
  const { hw, model, software } = o;
  const devices = Arr.map(hw.devices, (d) => ({
    id: d.id,
    name: d.name,
    backend: d.backend,
    totalMib: d.totalMib,
    freeMib: d.freeMib,
    otherUsedMib: d.otherUsedMib ?? 0,
    budgetMib: budgetBytes(d) / MiB,
    role: deviceRole(d, hw.devices),
    pcieGen: d.pcieGen ?? null,
    pcieWidth: d.pcieWidth ?? null,
    pcieGenMax: d.pcieGenMax ?? null,
    pcieWidthMax: d.pcieWidthMax ?? null,
    p2p: d.p2p ?? null,
  }));
  return {
    devices,
    gpus: Arr.filter(devices, (d) => d.role === 'gpu'),
    cpu: {
      model: hw.cpu.model,
      physicalCores: hw.cpu.physicalCores,
      logicalThreads: hw.cpu.logicalThreads,
      numaNodes: hw.cpu.numaNodes,
      flags: hw.cpu.flags,
    },
    ram: { totalBytes: hw.ramTotalBytes, availableBytes: hw.ramAvailableBytes },
    model: {
      name: model.name,
      arch: model.arch,
      quant: model.quant,
      params: model.params,
      fileBytes: model.fileBytes,
      contextLength: model.contextLength,
      blockCount: model.blockCount,
      embeddingLength: model.embeddingLength,
      vocabSize: model.vocabSize,
      expertCount: model.expertCount,
      expertUsedCount: model.expertUsedCount,
      nextnLayers: model.nextnLayers,
      // As the estimator reads it: experts declared, and their tensors present
      moe: model.expertCount > 0 && Arr.some(model.tensors, (t) => EXPERTS.test(t.name)),
      recurrent: model.recurrent,
      headCount: model.headCount,
      headCountKv: model.headCountKv,
      keyLength: model.keyLength,
      valueLength: model.valueLength,
      fullAttentionInterval: model.fullAttentionInterval,
      slidingWindow: model.slidingWindow,
      swaPattern: model.swaPattern,
    },
    software: {
      build: software.build,
      commit: software.commit,
      backends: Arr.dedupe(Arr.map(hw.devices, (d) => d.backend)),
      flags: software.flags,
      version: VERSION,
    },
  };
};
