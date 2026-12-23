import type { DownloadItem, DownloadLive, HfGgufInfo } from '@llama-webui/shared';
import { GiB } from '@llama-webui/shared';
import { expect, test } from 'vitest';
import {
  baseName,
  hfReference,
  hubFileUrl,
  isRegular,
  memoryRows,
  offloadedWeightsBytes,
  queueParts,
  shortSha,
} from './details';

const SHA = 'a'.repeat(40);

const item = (i: Partial<DownloadItem>): DownloadItem => ({
  id: 1,
  repo: 'org/repo-GGUF',
  revision: SHA,
  key: 'Q8_0/repo-Q8_0-00001-of-00003.gguf',
  name: 'repo-Q8_0',
  quant: 'Q8_0',
  kind: 'model',
  dir: '/models/org/repo-GGUF',
  files: [
    { path: 'Q8_0/repo-Q8_0-00001-of-00003.gguf', size: 100, sha256: null, done: true },
    { path: 'Q8_0/repo-Q8_0-00002-of-00003.gguf', size: 100, sha256: null, done: false },
    { path: 'Q8_0/repo-Q8_0-00003-of-00003.gguf', size: 50, sha256: null, done: false },
  ],
  replaces: false,
  status: 'downloading',
  bytesDone: 100,
  totalBytes: 250,
  error: null,
  code: null,
  createdAt: 1,
  finishedAt: null,
  ...i,
});

const live = (l: Partial<DownloadLive>): DownloadLive => ({
  id: 1,
  phase: 'downloading',
  file: 'Q8_0/repo-Q8_0-00002-of-00003.gguf',
  bytesDone: 140,
  totalBytes: 250,
  bps: 10,
  retryAt: null,
  ...l,
});

test('queueParts: the parts written, the one being written with its own bytes, the ones waiting', () => {
  expect(queueParts(item({}), live({})).map((p) => [p.state, p.bytes])).toEqual([
    ['done', 100],
    ['current', 40],
    ['waiting', 0],
  ]);
  // The live bytes never go past the part or below zero.
  expect(queueParts(item({}), live({ bytesDone: 999 }))[1]?.bytes).toBe(100);
  expect(queueParts(item({}), live({ bytesDone: 10 }))[1]?.bytes).toBe(0);
  // Queued: nothing is being written; finished: every part is written.
  expect(queueParts(item({ status: 'queued' }), null).map((p) => p.state)).toEqual(['done', 'waiting', 'waiting']);
  expect(queueParts(item({ status: 'done' }), null).map((p) => p.state)).toEqual(['done', 'done', 'done']);
});

test('queueParts: the parts of an update are staged until they replace the version on disk together', () => {
  const files = item({}).files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, done: false }));
  const update = item({ replaces: true, files });
  const second = live({ bytesDone: 140 });
  expect(queueParts(update, second).map((p) => [p.state, p.bytes])).toEqual([
    ['staged', 100],
    ['current', 40],
    ['waiting', 0],
  ]);
  const waiting = live({ phase: 'waiting', file: files[2]?.path ?? '', bytesDone: 250 });
  expect(queueParts(update, waiting).map((p) => p.state)).toEqual(['staged', 'staged', 'staged']);
});

test('queueParts: an item that ended has no part waiting, and a canceled one none written', () => {
  // Failed: the parts written stay on disk.
  expect(queueParts(item({ status: 'error' }), null).map((p) => p.state)).toEqual(['done', 'missing', 'missing']);
  // Canceled: what it wrote was deleted, the part marked done with it.
  expect(queueParts(item({ status: 'canceled' }), null).map((p) => p.state)).toEqual(['missing', 'missing', 'missing']);
});

const header = (i: Partial<HfGgufInfo>): HfGgufInfo => ({
  source: 'hub',
  kind: 'model',
  arch: 'llama',
  name: '',
  quant: 'Q4_K_M',
  params: 1e9,
  contextLength: 131072,
  blockCount: 32,
  embeddingLength: 4096,
  headCount: 32,
  headCountKv: 8,
  vocabSize: 128256,
  expertCount: 0,
  expertUsedCount: 0,
  nextnLayers: 0,
  recurrent: false,
  slidingWindow: null,
  hasChatTemplate: true,
  tensorCount: 291,
  weights: { embedBytes: 0, outputBytes: 0, layersBytes: 0, expertsBytes: 0, otherBytes: 0, totalBytes: 4 * GiB },
  kv: [
    { ctx: 4096, bytes: 0.5 * GiB },
    { ctx: 32768, bytes: 4 * GiB },
  ],
  slots: 4,
  recurrentBytes: 0,
  onDemandBytes: 0,
  hostBytes: 0,
  ...i,
});

test('memoryRows: the weights, the KV cache and the recurrent state at each context, against the VRAM', () => {
  expect(memoryRows(header({}), 10 * GiB)).toEqual([
    { ctx: 4096, kvBytes: 0.5 * GiB, totalBytes: 4.5 * GiB, fit: 'fits' },
    { ctx: 32768, kvBytes: 4 * GiB, totalBytes: 8 * GiB, fit: 'fits' },
  ]);
  expect(memoryRows(header({ recurrentBytes: GiB }), 8 * GiB).map((r) => [r.totalBytes, r.fit])).toEqual([
    [5.5 * GiB, 'fits'],
    [9 * GiB, 'offload'],
  ]);
  // Without a GPU, no fit.
  expect(memoryRows(header({}), 0).map((r) => r.fit)).toEqual([null, null]);
});

test('memoryRows: a table read on demand and the weights kept in RAM are in no total', () => {
  const lazy = header({
    weights: { embedBytes: GiB, outputBytes: 0, layersBytes: 0, expertsBytes: 0, otherBytes: 0, totalBytes: 16 * GiB },
    onDemandBytes: 11 * GiB,
    hostBytes: GiB,
  });
  expect(memoryRows(lazy, 10 * GiB).map((r) => [r.totalBytes, r.fit])).toEqual([
    [4.5 * GiB, 'fits'],
    [8 * GiB, 'fits'],
  ]);
  expect(offloadedWeightsBytes(lazy)).toBe(4 * GiB);
  expect(offloadedWeightsBytes(header({}))).toBe(4 * GiB);
  expect(offloadedWeightsBytes(header({ hostBytes: GiB }))).toBe(3 * GiB);
});

test('the links and labels of a variant', () => {
  expect(shortSha(SHA)).toBe('aaaaaaaaaaaa');
  expect(baseName('Q8_0/repo-Q8_0-00001-of-00003.gguf')).toBe('repo-Q8_0-00001-of-00003.gguf');
  expect(baseName('m.gguf')).toBe('m.gguf');
  expect(hubFileUrl('https://huggingface.co/org/repo', SHA, 'Q8 0/m#1.gguf')).toBe(
    `https://huggingface.co/org/repo/blob/${SHA}/Q8%200/m%231.gguf`,
  );
  const model = { quant: 'Q4_K_M', kind: 'model', draftType: null } as const;
  expect(hfReference('org/repo', model)).toBe('org/repo:Q4_K_M');
  expect(hfReference('org/repo', { ...model, quant: null })).toBe('org/repo');
  // `-hf` only finds a model by its tag: it would take another file than the projector or the draft.
  expect(hfReference('org/repo', { ...model, kind: 'mmproj' })).toBeNull();
  expect(hfReference('org/repo', { ...model, draftType: 'mtp' })).toBeNull();
  expect([isRegular('model', null), isRegular('model', 'mtp'), isRegular('mmproj', null)]).toEqual([
    true,
    false,
    false,
  ]);
});
