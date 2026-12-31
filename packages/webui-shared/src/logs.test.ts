import { Option } from 'effect';
import { expect, test } from 'vitest';
import { classifyLine, lastLaunch, LAUNCH_LOG_PREFIX, type LogLine, type LogView, mergeLogs, onBoot } from './logs.ts';

const line = (seq: number): LogLine => ({ seq, text: `l${seq}`, level: 'info', kind: 'other' });
const view = (seqs: number[], extra: Partial<LogView> = {}): LogView => ({
  lines: seqs.map(line),
  seq: (seqs.at(-1) ?? -1) + 1,
  bootId: 'a',
  hiddenBefore: -1,
  ...extra,
});

test('onBoot: same boot → nothing changes; another boot → everything starts over, hiding included', () => {
  const v = view([0, 1, 2], { hiddenBefore: 3 });
  expect(onBoot(v, 'a')).toBe(v);
  expect(onBoot(v, 'b')).toEqual({ lines: [], seq: 0, bootId: 'b', hiddenBefore: -1 });
  expect(onBoot({ ...v, bootId: null }, 'a')).toEqual({ ...v, bootId: 'a' }); // first hello: adopt it
});

test('lastLaunch: the last launch line and what follows it', () => {
  const launch = (seq: number): LogLine => ({ ...line(seq), text: `${LAUNCH_LOG_PREFIX} llama-server` });
  expect(lastLaunch([launch(0), line(1), launch(2), line(3), line(4)])).toEqual(
    Option.some({ launch: launch(2), after: [line(3), line(4)] }),
  );
  expect(lastLaunch([line(0)])).toEqual(Option.none());
});

test('mergeLogs: append at the end, deduplicated and sorted replay, cap', () => {
  expect(mergeLogs(view([0, 1]), [line(2), line(3)], 10).lines.map((l) => l.seq)).toEqual([0, 1, 2, 3]);
  const replayed = mergeLogs(view([0, 3]), [line(1), line(2), line(3)], 10);
  expect(replayed.lines.map((l) => l.seq)).toEqual([0, 1, 2, 3]);
  expect(replayed.seq).toBe(4);
  expect(mergeLogs(view([0, 1, 2]), [line(3), line(4)], 3).lines.map((l) => l.seq)).toEqual([2, 3, 4]);
});

test("classifyLine: the level from llama.cpp's prefix, else from the words; the kind from the body", () => {
  expect(classifyLine('0.00.123.456 I srv  main: server is listening')).toEqual({ level: 'info', kind: 'srv' });
  expect(classifyLine('1.02.003.004 W slot launch_slot_: id  0 | task 3')).toEqual({ level: 'warn', kind: 'slot' });
  expect(classifyLine('0.0 E   ggml_cuda: out of memory')).toEqual({ level: 'error', kind: 'other' });
  expect(classifyLine('0.0 D ')).toEqual({ level: 'debug', kind: 'other' });
  expect(classifyLine('srv  load_model: failed to load')).toEqual({ level: 'error', kind: 'srv' });
  expect(classifyLine(`0.0 D ${' '.repeat(50_000)}\r`)).toEqual({ level: 'debug', kind: 'other' });
});
