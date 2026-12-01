import { type Diagnostic, forEachDiagnostic, setDiagnosticsEffect } from '@codemirror/lint';
import { type EditorState, type Extension, StateEffect, StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import type { CodeDiagnostic } from './ranges';

/** Diagnostics as CodeMirror shows them, kept inside a document of `length` (one computed for an older text never throws). */
export const toCmDiagnostics = (diagnostics: ReadonlyArray<CodeDiagnostic>, length: number): Diagnostic[] =>
  diagnostics.map((d) => {
    const from = Math.min(Math.max(d.from, 0), length);
    return { from, to: Math.min(Math.max(d.to, from), length), severity: d.severity, message: d.message };
  });

// The diagnostics under the cursor, in a tooltip while the field has the focus: the keyboard's way to the messages
// that the mouse reads by hovering.
const setFocused = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setFocused) ? e.value : v), value),
  provide: () => EditorView.focusChangeEffect.of((_, focusing) => setFocused.of(focusing)),
});
// Changes each time diagnostics are set, so the tooltip is computed again
const diagnosticsSet = StateField.define<number>({
  create: () => 0,
  update: (n, tr) => (tr.effects.some((e) => e.is(setDiagnosticsEffect)) ? n + 1 : n),
});

const cursorTooltip = (state: EditorState): Tooltip | null => {
  const { main } = state.selection;
  if (!state.field(focused) || !main.empty) return null;
  const found: Array<{ from: number; d: Diagnostic }> = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (from <= main.head && main.head <= to) found.push({ from, d });
  });
  if (found.length === 0) return null;
  return {
    pos: Math.min(...found.map((f) => f.from)),
    above: true,
    create: () => {
      const dom = document.createElement('ul');
      dom.className = 'cm-tooltip-lint';
      for (const { d } of found) {
        const li = dom.appendChild(document.createElement('li'));
        li.className = `cm-diagnostic cm-diagnostic-${d.severity}`;
        li.textContent = d.message;
      }
      return { dom };
    },
  };
};

/** The messages of the diagnostics under the cursor, shown above it while the field has the focus. */
export const cursorDiagnostics: Extension = [
  focused,
  diagnosticsSet,
  showTooltip.compute(['doc', 'selection', focused, diagnosticsSet], cursorTooltip),
];
