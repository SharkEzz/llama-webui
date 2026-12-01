import { compile, complete } from '@llama-webui/presets';
import type { Preset, PresetEvaluation } from '@llama-webui/shared';
import { assert, describe, it } from 'vitest';
import { CONTEXT } from '../../../../../packages/webui-presets/src/testing/context.ts';
import { accept, offsetOf, problemsSummary, saveBlock, shownDiagnostics } from './editor';

const { estimate: _estimate, ...MACHINE } = CONTEXT;

const EMPTY_EVALUATION: PresetEvaluation = {
  diagnostics: [],
  refusals: [],
  objective: null,
  pins: null,
  estimate: null,
  score: null,
  machine: MACHINE,
  around: null,
};

const PRESET: Preset = {
  slug: 'a',
  name: 'A',
  description: '',
  source: 'preset "A"\n',
  origin: 'local',
  dynamic: false,
  reads: [],
  emits: { pins: [], flags: [], env: [], sweeps: [] },
  diagnostics: [],
  updatedAt: 1,
};

describe('the preset editor', () => {
  it('the editor shows a diagnostic once, the compiler first (#176)', () => {
    const compiled = compile('preset "x"\nlet a = 1\nub = 512 / count(gpus where backend == "Nope")');
    const runtime = { message: 'division by zero', severity: 'error' as const, line: 3, column: 6, length: 4 };
    const evaluation = { ...EMPTY_EVALUATION, diagnostics: [...compiled.diagnostics, runtime] };
    assert.deepStrictEqual(
      shownDiagnostics({ compiled, evaluation }).map((d) => d.message),
      ['a is never read', 'division by zero'],
    );
    assert.deepStrictEqual(shownDiagnostics({ compiled, evaluation: null }), compiled.diagnostics);
  });

  it('a diagnostic is found in the source (#176)', () => {
    assert.strictEqual(offsetOf('preset "x"\nub = 1', { line: 2, column: 6 }), 16);
    assert.strictEqual(offsetOf('a', { line: 9, column: 9 }), 1);
    assert.strictEqual(offsetOf('﻿ab', { line: 1, column: 2 }), 2);
  });

  it.each([
    [{ origin: 'shipped' }, 'preset "A"\n', 'read-only'],
    [{ origin: 'local' }, 'preset "A"\n', 'unchanged'],
    [{ origin: 'local' }, 'preset "A"\nub = nope', 'errors'],
    [{ origin: 'local' }, 'preset "A"\nub = 512\n', null],
  ] as const)('saving %j with %j is %s (#176)', (patch, draft, expected) =>
    assert.strictEqual(saveBlock({ preset: { ...PRESET, ...patch }, draft, compiled: compile(draft) }), expected),
  );

  it('a completion replaces the word being typed (#176)', () => {
    const source = 'preset "x"\nub = cou + 1';
    const completion = complete({ source, offset: 19 });
    assert.deepStrictEqual(accept({ source, completion, label: 'count' }), {
      source: 'preset "x"\nub = count + 1',
      cursor: 21,
    });
  });

  it('a completion in the middle of a word replaces the whole word (#176)', () => {
    const source = 'ub = coXunt';
    const completion = complete({ source, offset: 7 });
    assert.deepStrictEqual(accept({ source, completion, label: 'count' }), { source: 'ub = count', cursor: 10 });
  });
});

describe('problemsSummary', () => {
  it('the problems summary (#193)', () => {
    assert.strictEqual(problemsSummary([]), 'No problem found.');
    assert.strictEqual(problemsSummary([{ severity: 'error' }]), '1 error');
    assert.strictEqual(
      problemsSummary([{ severity: 'error' }, { severity: 'warning' }, { severity: 'error' }]),
      '2 errors, 1 warning',
    );
    assert.strictEqual(problemsSummary([{ severity: 'warning' }]), '1 warning');
  });
});
