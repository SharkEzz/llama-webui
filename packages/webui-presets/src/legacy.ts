import type { PresetId, PresetSnapshot } from '@llama-webui/shared';

/**
 * What a sweep stored before snapshots ranks by: the snapshots of the shipped presets when sweeps began to keep one.
 * Frozen: a later change of a shipped preset leaves them alone, a sweep stored with the old literal still ranks the same.
 */
export const LEGACY_SNAPSHOTS: Readonly<Record<PresetId, PresetSnapshot>> = {
  chat: { id: 'chat', name: 'Responsive chat', ctxMin: 8192, score: 'tg' },
  agent: { id: 'agent', name: 'Agent & RAG', ctxMin: 16384, score: '0.6 * pp + 0.4 * tg' },
  context: { id: 'context', name: 'Max context', ctxMin: 8192, score: 'ctx * 1000000 + tg' },
  fit: { id: 'fit', name: 'Make the model fit', ctxMin: 8192, score: 'tg' },
  big: { id: 'big', name: '100 GB model', ctxMin: 8192, score: 'tg' },
};
