import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { RequestRecord, SlotView } from '../monitor.ts';
import {
  foldRecent,
  kvUsage,
  type LlamaRaw,
  lastRequestStats,
  liveRates,
  mergeRequestStats,
  parsePrometheus,
  parseSlots,
  requestDelta,
  withCachedTokens,
  specStats,
} from './metrics.ts';

const fixture = (path: string) => readFile(join(import.meta.dirname, '../../../../testdata', path), 'utf8');

const after = parsePrometheus(await fixture('metrics-after.txt'));
const idle = parsePrometheus(await fixture('metrics-idle.txt'));

describe('parsePrometheus', () => {
  test('reads plain and labelled series', () => {
    expect(after.get('llamacpp:tokens_predicted_total')).toBe(300);
    expect(after.get('llamacpp:spec_decode_num_accepted_tokens_per_pos_total{position="0"}')).toBe(102);
    expect(after.has('# HELP')).toBe(false);
  });
  test('skips garbage', () => {
    const m = parsePrometheus('a 1\nb notanumber\n\n# c\nd 2.5');
    expect([...m.entries()]).toStrictEqual([
      ['a', 1],
      ['d', 2.5],
    ]);
  });
});

describe('parseSlots', () => {
  test('busy slot', async () => {
    expect(parseSlots(JSON.parse(await fixture('slots-busy.json')))[0]).toStrictEqual({
      id: 0,
      nCtx: 40192,
      processing: true,
      idTask: 2,
      nPromptTokens: 92,
      nPromptProcessed: 68,
      nDecoded: 21,
      nRemain: 279,
    });
  });
  test('idle slot', async () => {
    const s = parseSlots(JSON.parse(await fixture('slots-idle.json')))[0]!;
    expect(s.processing).toBe(false);
    expect(s.nDecoded).toBe(0);
    expect(s.idTask).toBe(null);
  });
  test('garbage', () => {
    expect(parseSlots({})).toStrictEqual([]);
    expect(parseSlots([null, 3])).toStrictEqual([]);
  });
  test('next_token as object', () => {
    expect(parseSlots([{ id: 1, is_processing: true, next_token: { n_decoded: 4 } }])[0]!.nDecoded).toBe(4);
  });
});

const slot = (o: Partial<SlotView>): SlotView => ({
  id: 0,
  nCtx: 100,
  processing: true,
  idTask: 2,
  nPromptTokens: 0,
  nPromptProcessed: 0,
  nDecoded: 0,
  nRemain: null,
  ...o,
});
const raw = (at: number, slots: SlotView[]): LlamaRaw => ({ at, health: 'ok', slots, metrics: null });

describe('liveRates', () => {
  test('same task delta', () => {
    expect(liveRates(raw(0, [slot({ nDecoded: 21 })]), raw(1000, [slot({ nDecoded: 26 })])).genTps).toBe(5);
  });
  test('task changed → current value', () => {
    expect(liveRates(raw(0, [slot({ nDecoded: 21 })]), raw(1000, [slot({ idTask: 3, nDecoded: 4 })])).genTps).toBe(4);
  });
  test('prompt processing rate', () => {
    const r = liveRates(raw(0, [slot({ nPromptProcessed: 10 })]), raw(500, [slot({ nPromptProcessed: 30 })]));
    expect(r.ppTps).toBe(40);
  });
  test('no prev or idle → 0', () => {
    expect(liveRates(null, raw(1000, [slot({ nDecoded: 5 })]))).toStrictEqual({ genTps: 0, ppTps: 0 });
    expect(liveRates(raw(0, [slot({})]), raw(1000, [slot({ processing: false, nDecoded: 9 })]))).toStrictEqual({
      genTps: 0,
      ppTps: 0,
    });
  });
});

describe('lastRequestStats', () => {
  test('computes per-request rates from counter deltas', () => {
    const s = lastRequestStats(idle, after)!;
    expect(s.genTps!).toBeCloseTo(300 / 3.00709, 2);
    expect(s.ppTps!).toBeCloseTo(48 / 0.280905, 2);
    expect(s.specAccept!).toBeCloseTo(173 / 378, 4);
  });
  test('unchanged → null', () => expect(lastRequestStats(after, after)).toBe(null));
});

test('specStats', () => {
  const s = specStats(after);
  expect(s.acceptCum!).toBeCloseTo(173 / 378, 3);
  expect(s.drafts).toBe(126);
  expect(s.draftTokens).toBe(378);
  expect(s.accepted).toBe(173);
  expect(s.meanAcceptedPerDraft!).toBeCloseTo(173 / 126, 3);
  expect(s.perPos).toHaveLength(3);
  expect(s.perPos[0]!).toBeCloseTo(102 / 126, 3);
  expect(s.perPos[1]!).toBeCloseTo(52 / 126, 3);
  expect(s.perPos[2]!).toBeCloseTo(19 / 126, 3);
  expect(specStats(idle).acceptCum).toBe(null);
});

describe('mergeRequestStats (prompt and generation counters land on different ticks)', () => {
  test('generation delta keeps the prompt rate of the same request', () => {
    const afterPrompt = mergeRequestStats(null, { genTps: null, ppTps: 124.6, specAccept: null });
    const afterGen = mergeRequestStats(afterPrompt, { genTps: 44.7, ppTps: null, specAccept: 0.415 });
    expect(afterGen).toStrictEqual({ genTps: 44.7, ppTps: 124.6, specAccept: 0.415 });
  });
  test('a new prompt starts a new request', () => {
    const prev = { genTps: 44.7, ppTps: 124.6, specAccept: 0.415 };
    expect(mergeRequestStats(prev, { genTps: null, ppTps: 90, specAccept: null })).toStrictEqual({
      genTps: null,
      ppTps: 90,
      specAccept: null,
    });
  });
  test('both in one delta', () => {
    const d = { genTps: 5, ppTps: 27.8, specAccept: 0.8 };
    expect(mergeRequestStats({ genTps: 1, ppTps: 1, specAccept: 1 }, d)).toStrictEqual(d);
  });
  test('null delta keeps previous', () => {
    const prev = { genTps: 1, ppTps: 2, specAccept: 0.5 };
    expect(mergeRequestStats(prev, null)).toBe(prev);
  });
});

describe('context usage and recent requests', () => {
  const busy = (p: number, d: number, ctx: number): SlotView => ({
    id: 0,
    nCtx: ctx,
    processing: true,
    idTask: 1,
    nPromptTokens: p,
    nPromptProcessed: p,
    nDecoded: d,
    nRemain: null,
  });

  test('kvUsage sums slots; generated tokens are already in n_prompt_tokens', () => {
    // Real slot mid-generation: a 29-token prompt, 1110 generated, n_prompt_tokens 1142.
    expect(kvUsage([busy(1142, 1110, 64512), busy(0, 0, 64512)])).toStrictEqual({
      usedTokens: 1142,
      totalTokens: 129024,
    });
    expect(kvUsage([])).toBe(null);
    expect(kvUsage(null)).toBe(null);
    expect(kvUsage([busy(0, 0, 0)])).toBe(null);
  });

  const metricsMap = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, v]) => [`llamacpp:${k}`, v]));

  test('requestDelta', () => {
    const prev = metricsMap({
      prompt_tokens_total: 0,
      prompt_tokens_cached_total: 0,
      prompt_seconds_total: 0,
      tokens_predicted_total: 0,
      tokens_predicted_seconds_total: 0,
    });
    const cur = metricsMap({
      prompt_tokens_total: 68,
      prompt_tokens_cached_total: 20,
      prompt_seconds_total: 2,
      tokens_predicted_total: 0,
      tokens_predicted_seconds_total: 0,
    });
    expect(requestDelta(prev, cur, 5)).toStrictEqual({
      at: 5,
      promptTokens: 68,
      cachedTokens: 20,
      genTokens: 0,
      promptSec: 2,
      genSec: null,
      ppTps: 34,
      genTps: null,
      specAccept: null,
    });
    expect(requestDelta(cur, cur, 6)).toBe(null);
    const gen = metricsMap({
      prompt_tokens_total: 68,
      prompt_seconds_total: 2,
      tokens_predicted_total: 300,
      tokens_predicted_seconds_total: 60,
      spec_decode_num_draft_tokens_total: 10,
      spec_decode_num_accepted_tokens_total: 5,
    });
    expect(requestDelta(cur, gen, 7)).toMatchObject({
      promptTokens: 0,
      genTokens: 300,
      genSec: 60,
      genTps: 5,
      specAccept: 0.5,
    });
  });

  test('withCachedTokens keeps the cached tokens counted before the end of their prompt', () => {
    const m = (prompt: number, cached: number, gen = 0) =>
      new Map([
        ['llamacpp:prompt_tokens_total', prompt],
        ['llamacpp:prompt_tokens_cached_total', cached],
        ['llamacpp:tokens_predicted_total', gen],
      ]);
    const tick = (waiting: number, prev: Map<string, number>, cur: Map<string, number>) =>
      withCachedTokens(requestDelta(prev, cur, 1), { waiting, prev, cur });
    const started = tick(0, m(0, 0), m(0, 20_000));
    expect(started).toStrictEqual({ delta: null, waiting: 20_000 });
    // The end of another request's generation does not take them.
    const other = tick(started.waiting, m(0, 20_000), m(0, 20_000, 5));
    expect(other).toMatchObject({ delta: { genTokens: 5, cachedTokens: 0 }, waiting: 20_000 });
    const ended = tick(other.waiting, m(0, 20_000, 5), m(300, 20_000, 5));
    expect(ended).toMatchObject({ delta: { promptTokens: 300, cachedTokens: 20_000 }, waiting: 0 });
    // Both in one tick.
    expect(tick(0, m(0, 0), m(300, 20_000)).delta?.cachedTokens).toBe(20_000);
  });

  test('foldRecent starts on prompt deltas and completes on generation-only deltas', () => {
    const p: RequestRecord = {
      at: 1,
      promptTokens: 68,
      cachedTokens: 0,
      genTokens: 0,
      promptSec: 2,
      genSec: null,
      ppTps: 34,
      genTps: null,
      specAccept: null,
    };
    const g: RequestRecord = {
      at: 2,
      promptTokens: 0,
      cachedTokens: 0,
      genTokens: 300,
      promptSec: null,
      genSec: 60,
      ppTps: null,
      genTps: 5,
      specAccept: 0.5,
    };
    const l1 = foldRecent([], p);
    const l2 = foldRecent(l1, g);
    expect(l2).toStrictEqual([{ ...p, genTokens: 300, genSec: 60, genTps: 5, specAccept: 0.5 }]);
    expect(foldRecent(l2, { ...g, genTokens: 100, genSec: 20, specAccept: null })[0]).toMatchObject({
      genTokens: 400,
      genSec: 80,
      genTps: 5,
      specAccept: 0.5,
    });
    expect(foldRecent(l2, { ...p, at: 3 }).map((r) => r.at)).toStrictEqual([3, 1]);
    expect(foldRecent([], g)).toStrictEqual([g]);
    expect(foldRecent(l2, null)).toBe(l2);
    // Kept for wide dashboards, where Recent requests grows to fill its column.
    const many = Array.from({ length: 45 }, (_, i) => ({ ...p, at: i })).reduce<RequestRecord[]>(
      (l, r) => foldRecent(l, r),
      [],
    );
    expect(many).toHaveLength(40);
    expect(many[0]!.at).toBe(44);
  });
});
