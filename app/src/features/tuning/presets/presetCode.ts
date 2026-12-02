// What the code editor shows of a preset, as pure functions of its source.
import {
  type Compiled,
  compile,
  complete,
  type Expr,
  formatSource,
  hoverAt,
  marks,
  valueAt,
} from '@llama-webui/presets';
import type { Diagnostic, EstimateView, PresetEvaluation, PresetMachine } from '@llama-webui/shared';
import { Option } from 'effect';
import type { CodeDiagnostic, ToneRange } from '@/components/code/ranges';
import { accept, offsetOf } from './editor';

/** The language's diagnostics at their offsets, each over one character at least (an empty span is a place). */
export const presetToCode = (source: string, diagnostics: ReadonlyArray<Diagnostic>): CodeDiagnostic[] =>
  diagnostics.map((d) => {
    const from = offsetOf(source, d);
    return {
      from,
      to: Math.min(from + Math.max(d.length, 1), source.length),
      severity: d.severity,
      message: d.message,
    };
  });

/** The source's colours, as the language reads it: one range per mark, of its kind. */
export const presetRanges = (source: string): ToneRange[] =>
  marks(source).map((m) => ({ from: m.from, to: m.to, tone: m.kind }));

/** An item of the completion list, with what its info shows. */
export interface PresetOption {
  label: string;
  detail: string;
  doc?: string | undefined;
  /** The llama-server flag a field stands for, whose help the info adds. */
  flag?: string | undefined;
}

/**
 * What may be typed at `pos`. As one types: only while a word is typed or right after a dot, and not when the word typed
 * is already the only item; asked for (`explicit`, Ctrl+Space or Alt+I): everything the place takes. Never inside a
 * string or a comment.
 */
export const presetCompletion = (
  source: string,
  pos: number,
  explicit = false,
): { from: number; to: number; options: PresetOption[] } | null => {
  const completion = complete({ source, offset: pos });
  const typed = source.slice(completion.from, completion.to);
  const [only, ...others] = completion.items;
  if (!only) return null;
  if (!explicit && typed === '' && source[pos - 1] !== '.') return null;
  if (!explicit && others.length === 0 && only.label === typed) return null;
  return {
    from: completion.from,
    to: completion.to,
    options: completion.items.map((i) => ({ label: i.label, detail: i.detail, doc: i.doc, flag: i.flag })),
  };
};

/**
 * A pick of `label` for the word typed in `[from, to)`, as one change (the rest of the word after the cursor replaced
 * too, as `accept` does) and where the cursor goes: text and cursor in one transaction (#189).
 */
export const acceptEdit = (
  source: string,
  from: number,
  to: number,
  label: string,
): { changes: { from: number; to: number; insert: string }; cursor: number } => {
  const next = accept({ source, completion: { from, to, items: [] }, label });
  return {
    changes: { from, to: from + source.length - next.source.length + label.length, insert: label },
    cursor: next.cursor,
  };
};

const isBlank = (line: string) => line.trim() === '';

/** The offset of each line of `text` that is not blank. */
const statementStarts = (text: string): number[] => {
  const starts: number[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    if (!isBlank(line)) starts.push(start);
    start += line.length + 1;
  }
  return starts;
};

/**
 * The source in the language's style, as one change of the whole text, and where the cursor goes: the start of the
 * line that holds the same statement (formatting only removes blank lines, so the k-th line that is not blank stays
 * the k-th), the next one from a blank line, or the end. Null when the source is already formatted.
 */
export const formatEdit = (
  source: string,
  cursor: number,
): { changes: { from: 0; to: number; insert: string }; cursor: number } | null => {
  const formatted = formatSource(source);
  if (formatted === source) return null;
  const lineStart = source.lastIndexOf('\n', cursor - 1) + 1;
  const before = statementStarts(source).filter((s) => s < lineStart).length;
  return {
    changes: { from: 0, to: source.length, insert: formatted },
    cursor: statementStarts(formatted)[before] ?? formatted.length,
  };
};

/** What the last evaluation gives the hover: its machine, the estimate when it is of the current draft. */
export interface PresetValues {
  machine: PresetMachine;
  estimate: EstimateView | null;
  /** An evaluation is in flight: a value that waits for the estimate says so. */
  evaluating: boolean;
}

/**
 * What the hover reads of the last evaluation: its machine, its estimate only while `draft` is the source it evaluated
 * (an estimate of another draft would show a value the draft does not have); null before any evaluation.
 */
export const presetValues = (
  evaluated: {
    readonly evaluation: PresetEvaluation | null;
    readonly source: string | null;
    readonly evaluating: boolean;
  },
  draft: string,
): PresetValues | null =>
  evaluated.evaluation === null
    ? null
    : {
        machine: evaluated.evaluation.machine,
        estimate: evaluated.source === draft ? evaluated.evaluation.around : null,
        evaluating: evaluated.evaluating,
      };

/**
 * The value a hover shows under its title: the place's on this machine, why it fails, that its statement's `when` does
 * not hold here, or that it waits for the estimate.
 */
export type HoverValue =
  | { kind: 'value'; text: string; bytes: string | null }
  | { kind: 'failed'; message: string }
  | { kind: 'unset' }
  | { kind: 'evaluating' };

/** What a hover shows: the place's range, its title in code, its doc, the help of the flag it stands for, its value. */
export interface PresetHover {
  from: number;
  to: number;
  title: string;
  doc: string | null;
  help: string | null;
  value: HoverValue | null;
}

// The last source hovered, compiled once for the hovers that follow on it
let last: Compiled | null = null;

/** The value of the hovered expression on the machine of `values`; null without an evaluation or a value to show. */
const hoverValue = (
  compiled: Compiled,
  hover: {
    readonly expr: Option.Option<Expr>;
    readonly name: Option.Option<string>;
    readonly when: Option.Option<Expr>;
  },
  values: PresetValues | null,
): HoverValue | null => {
  if (values === null || Option.isNone(hover.expr)) return null;
  const query = {
    expr: hover.expr.value,
    context: { machine: values.machine, estimate: Option.fromNullishOr(values.estimate) },
    name: Option.getOrUndefined(hover.name),
    when: Option.getOrUndefined(hover.when),
  };
  return Option.match(valueAt(compiled, query), {
    onNone: () => null,
    onSome: (v): HoverValue | null => {
      switch (v._tag) {
        case 'Value':
          return { kind: 'value', text: v.text, bytes: Option.getOrNull(v.bytes) };
        case 'Failed':
          return { kind: 'failed', message: v.message };
        case 'NotSet':
          return { kind: 'unset' };
        case 'NeedsEstimate':
          return values.evaluating ? { kind: 'evaluating' } : null;
      }
    },
  });
};

/**
 * What the place at `pos` is, with the help `help` gives of its flag and its value on the machine of `values`; null
 * when there is nothing to tell. `side` is CodeMirror's: -1 when the pointer is left of `pos`, on the right half of the
 * character before it.
 */
export const presetHover = (
  source: string,
  pos: number,
  help: (flag: string) => string | null,
  side: -1 | 1 = 1,
  values: PresetValues | null = null,
): PresetHover | null => {
  if (last?.source !== source) last = compile(source);
  const compiled = last;
  return Option.match(hoverAt(compiled, side < 0 ? pos - 1 : pos), {
    onNone: () => null,
    onSome: (h) => ({
      from: h.from,
      to: h.to,
      title: h.title,
      doc: Option.getOrNull(h.doc),
      help: Option.match(h.flag, { onNone: () => null, onSome: help }),
      value: hoverValue(compiled, h, values),
    }),
  });
};
