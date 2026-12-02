/// <reference types="vite/types/importMeta.d.ts" />
import { compile, marks } from '@llama-webui/presets';
import { CONTEXT } from '@llama-webui/presets/testing';
import type { PresetEvaluation } from '@llama-webui/shared';
import { assert, describe, it } from 'vitest';
import {
  acceptEdit,
  formatEdit,
  presetCompletion,
  presetHover,
  type PresetValues,
  presetRanges,
  presetToCode,
  presetValues,
} from './presetCode';

const PROGRAMS = import.meta.glob<string>('../../../../../packages/webui-presets/src/testdata/syntax/*.preset', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('presetToCode', () => {
  it('a preset diagnostic covers at least one character', () => {
    const [d] = presetToCode('ub = foo\n', [{ line: 1, column: 6, length: 0, severity: 'error', message: 'm' }]);
    assert.deepInclude(d, { from: 5, to: 6 });
  });

  it("after a BOM and \\r\\n the offset is the parser's", () => {
    const [d] = presetToCode('﻿a = 1\r\nub = x', [{ line: 2, column: 6, length: 1, severity: 'error', message: 'm' }]);
    assert.deepInclude(d, { from: 13, to: 14 });
  });
});

describe('presetRanges', () => {
  it('every mark is a range of its kind, on every syntax program (#176)', () => {
    assert.isAbove(Object.keys(PROGRAMS).length, 5);
    for (const source of [...Object.values(PROGRAMS), '﻿preset "x" # c\r\nub = if then']) {
      const ranges = presetRanges(source);
      assert.deepStrictEqual(
        ranges,
        marks(source).map((m) => ({ from: m.from, to: m.to, tone: m.kind })),
      );
      for (const [i, r] of ranges.entries()) if (i > 0) assert.isAtLeast(r.from, ranges[i - 1]!.to);
    }
  });
});

describe('presetCompletion', () => {
  const labels = (source: string, pos: number, explicit?: boolean) =>
    presetCompletion(source, pos, explicit)?.options.map((o) => o.label) ?? null;

  it('an explicit request lists everything at the place (#193)', () => {
    assert.includeMembers(labels('preset "x"\n', 11, true) ?? [], ['pin', 'ctxTarget']);
    assert.includeMembers(labels('preset "x"\nub = ', 16, true) ?? [], ['gpus', 'count']);
    assert.isNull(labels('preset "x"\nub = ', 16));
    assert.isNull(labels('description "', 13, true));
    assert.isNull(labels('preset "x" # ', 13, true));
    assert.deepStrictEqual(labels('preset "x"\nlet', 14, true), ['let']);
  });

  it('an item carries its doc and its flag (#193)', () => {
    const options = presetCompletion('preset "x"\npin o', 16)?.options ?? [];
    const ot = options.find((o) => o.label === 'ot');
    assert.strictEqual(ot?.flag, '-ot');
    const pin = presetCompletion('preset "x"\npi', 13)?.options.find((o) => o.label === 'pin');
    assert.match(pin?.doc ?? '', /parameter/);
  });

  it('the list opens on a typed word or after a dot, not on the only matching word (#176)', () => {
    assert.include(presetCompletion('le', 2)?.options.map((o) => o.label) ?? [], 'let');
    assert.isNotNull(presetCompletion('let a = model.', 14));
    assert.isNull(presetCompletion('ub = 1 ', 7));
    assert.isNull(presetCompletion('let', 3));
  });
});

describe('acceptEdit', () => {
  it('a pick is one change of the whole word, and the cursor after the name (#189)', () => {
    const source = 'ub = coXunt + 1';
    const edit = acceptEdit(source, 5, 7, 'count');
    assert.deepStrictEqual(edit, { changes: { from: 5, to: 11, insert: 'count' }, cursor: 10 });
    const { from, to, insert } = edit.changes;
    assert.strictEqual(source.slice(0, from) + insert + source.slice(to), 'ub = count + 1');
  });
});

describe('formatEdit', () => {
  it("formatting is one change and keeps the cursor's line (#176)", () => {
    assert.deepStrictEqual(formatEdit('ub=1\n\n\nscore=tg', 10), {
      changes: { from: 0, to: 15, insert: 'ub = 1\n\nscore = tg\n' },
      cursor: 8,
    });
    assert.isNull(formatEdit('ub = 1\n', 0));
  });

  it('a cursor on a blank line goes to the next statement, or the end (#176)', () => {
    assert.strictEqual(formatEdit('ub=1\n\n\nscore=tg', 5)?.cursor, 8);
    assert.strictEqual(formatEdit('ub=1\n\n', 6)?.cursor, 7);
  });
});

describe('presetToCode on a compiled source', () => {
  it('an underline after a BOM and \\r\\n sits on the faulty word (#176)', () => {
    const src = '﻿ub = 1\r\nscore = foo\r\n';
    const d = presetToCode(src, compile(src).diagnostics).find((c) => c.message.includes('foo'));
    assert.strictEqual(src.slice(d?.from, d?.to), 'foo');
  });
});

describe('presetHover', () => {
  const help = (flag: string) => (flag === '-ot' ? 'help of -ot' : null);

  it('a hover resolves the flag help (#193)', () => {
    const ot = presetHover('preset "x"\npin ot = []', 16, help);
    assert.match(ot?.title ?? '', /^ot: /);
    assert.strictEqual(ot?.help, 'help of -ot');
    assert.isNull(ot?.doc);
    const preset = presetHover('preset "x"\n', 0, help);
    assert.deepInclude(preset, { from: 0, to: 6, title: 'preset', help: null });
    assert.isString(preset?.doc);
  });

  it('the right half of the last character of a word is that word, the side CodeMirror gives (#193)', () => {
    // `count` ends at 21, where `(` starts: the pointer on the right half of `t` comes with 21 and side -1
    assert.match(presetHover('preset "x"\nub = count(gpus)', 21, help, -1)?.title ?? '', /^count\(/);
    assert.strictEqual(presetHover('preset "x"\nub = count(gpus)', 26, help, -1)?.title, 'gpus: list');
    assert.strictEqual(presetHover('preset "x"\nlet nn = 1\nub = nn', 29, help, -1)?.title, 'let nn: number');
    assert.match(presetHover('preset "x"\nub = count(gpus)', 21, help, 1)?.title ?? '', /^number/);
  });

  it('nothing to tell is null, an unknown flag has no help (#193)', () => {
    assert.isNull(presetHover('preset "x"\nub = 12', 16, help));
    assert.deepInclude(presetHover('preset "x"\nflag "--jinja"', 18, help), { title: 'flag "--jinja"', help: null });
  });
});

describe('presetHover values', () => {
  const help = () => null;
  const { estimate, ...machine } = CONTEXT;
  const values = (more: Partial<PresetValues> = {}): PresetValues => ({
    machine,
    estimate,
    evaluating: false,
    ...more,
  });
  /** The hover's value at the `|` of `text`. */
  const valueOf = (text: string, v: PresetValues | null) =>
    presetHover(text.replace('|', ''), text.indexOf('|'), help, 1, v)?.value;

  it('a hover shows the value on this machine (#193)', () => {
    assert.deepStrictEqual(valueOf('preset "x"\nub = cou|nt(gpus)', values()), {
      kind: 'value',
      text: String(CONTEXT.gpus.length),
      bytes: null,
    });
    assert.deepStrictEqual(valueOf('preset "x"\nub = ram.total|Bytes', values()), {
      kind: 'value',
      text: String(CONTEXT.ram.totalBytes),
      bytes: '61.0 GiB',
    });
  });

  it('a let named in bytes shows its size where it is bound too (#193)', () => {
    const value = valueOf('preset "x"\nlet free|Bytes = ram.totalBytes - 1\nub = freeBytes', values());
    assert.deepStrictEqual(value, { kind: 'value', text: String(CONTEXT.ram.totalBytes - 1), bytes: '61.0 GiB' });
  });

  it('no evaluation, no value (#193)', () => {
    assert.isNull(valueOf('preset "x"\nub = cou|nt(gpus)', null));
  });

  it('an estimate of another draft is not used (#193)', () => {
    const text = 'preset "x"\nflag "-np" = estimate.c|tx';
    assert.deepStrictEqual(valueOf(text, values({ estimate: null, evaluating: true })), { kind: 'evaluating' });
    assert.isNull(valueOf(text, values({ estimate: null })));
    assert.deepStrictEqual(valueOf(text, values()), { kind: 'value', text: String(estimate.ctx), bytes: null });
  });

  it('a statement whose when is false is not set, its expression still has its value (#193)', () => {
    const none = 'preset "x"\nenv "N" = 1 / (count(gpus) - count(gpus)) when count(gpus) > 99';
    assert.deepStrictEqual(valueOf(none.replace('"N', '"N|'), values()), { kind: 'unset' });
    assert.deepStrictEqual(valueOf(none.replace('1 /', '1 /|'), values()), {
      kind: 'failed',
      message: 'division by zero',
    });
    assert.deepStrictEqual(valueOf('preset "x"\nenv "N|" = 1 when count(gpus) > 0', values()), {
      kind: 'value',
      text: '1',
      bytes: null,
    });
    // A guard that waits for the estimate: the statement's value waits with it
    const late = 'preset "x"\nenv "N|" = 1 when estimate.ctx > 0';
    assert.deepStrictEqual(valueOf(late, values({ estimate: null, evaluating: true })), { kind: 'evaluating' });
  });

  it('a failure shows its message (#193)', () => {
    assert.deepStrictEqual(valueOf('preset "x"\nub = 1 /| (count(gpus) - count(gpus))', values()), {
      kind: 'failed',
      message: 'division by zero',
    });
  });
});

describe('presetValues', () => {
  const { estimate, ...machine } = CONTEXT;
  const SOURCE = 'preset "x"\nflag "-np" = estimate.ctx';
  const evaluation = (around: PresetEvaluation['around']): PresetEvaluation => ({
    diagnostics: [],
    refusals: [],
    objective: null,
    pins: null,
    estimate: null,
    score: null,
    machine,
    around,
  });
  const evaluated = { evaluation: evaluation(estimate), source: SOURCE, evaluating: false };

  it('the estimate of the evaluation while the draft is its source, the machine always (#193)', () => {
    assert.deepStrictEqual(presetValues(evaluated, SOURCE), { machine, estimate, evaluating: false });
    assert.deepStrictEqual(presetValues({ ...evaluated, evaluating: true }, `${SOURCE}\n`), {
      machine,
      estimate: null,
      evaluating: true,
    });
    // An undo back to the source evaluated: its estimate again
    assert.deepStrictEqual(presetValues(evaluated, SOURCE)?.estimate, estimate);
  });

  it('no evaluation, no values; a draft with errors, no estimate (#193)', () => {
    assert.isNull(presetValues({ evaluation: null, source: null, evaluating: true }, SOURCE));
    assert.deepStrictEqual(presetValues({ ...evaluated, evaluation: evaluation(null) }, SOURCE)?.estimate, null);
  });
});
