// The schemas the preset language (`@llama-webui/presets`) shares with the API: its diagnostics, what a preset asks
// of the estimator and what a sweep keeps of its preset.
import { Schema } from 'effect';

/** The longest source of a preset, in characters. */
export const PRESET_SOURCE_MAX = 65_536;

/** A problem in a preset's source, at a place of it: an error stops the preset, a warning never does. */
export const Diagnostic = Schema.Struct({
  message: Schema.String,
  severity: Schema.Literals(['error', 'warning']),
  line: Schema.Int,
  column: Schema.Int,
  length: Schema.Int,
}).annotate({
  identifier: 'Diagnostic',
  description:
    "A problem in a preset's source: its message, its severity (an error stops the preset, a warning never does), its 1-based line and column, and the length of the text it covers.",
});
export type Diagnostic = typeof Diagnostic.Type;

/** What a preset asks of the estimator. */
export const Objective = Schema.Struct({
  ctxTarget: Schema.Union([Schema.Int, Schema.Literal('unlimited')]),
  ctxMin: Schema.Int,
  kvPreferred: Schema.Literals(['f16', 'q8_0']),
  ub: Schema.Int,
  placement: Schema.Literals(['auto', 'wide']),
  ramOverflow: Schema.Literals(['refuse', 'allow']),
}).annotate({
  identifier: 'Objective',
  description:
    "What a preset asks of the estimator: the context it aims for (or the model's largest), the least context it accepts, the KV cache type it prefers, -ub, whether to spread the model over every card, and whether experts may overflow RAM.",
});
export type Objective = typeof Objective.Type;

/** What a sweep keeps of its preset: enough to name it, to plan its context and to rank its runs. */
export const PresetSnapshot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  ctxMin: Schema.Int,
  score: Schema.String,
}).annotate({
  identifier: 'PresetSnapshot',
  description:
    'What a sweep keeps of its preset: its id and name, the least context it accepts, and its score as an expression of the preset language that reads only the run (pp, tg, ctx, vramPeakMib, draftAcceptPct), what it read of the machine and the model written as its value when the sweep was created.',
});
export type PresetSnapshot = typeof PresetSnapshot.Type;

/** A flag or a variable an imported preset may not set, or a value it may not give it. */
export const PresetRefusal = Schema.Struct({
  kind: Schema.Literals(['flag', 'env']),
  name: Schema.String,
  message: Schema.String,
}).annotate({
  identifier: 'PresetRefusal',
  description:
    'A flag or a variable an imported preset may not set (outside the allow-list), or a value outside the rule the list gives it: its kind, its name and why.',
});
export type PresetRefusal = typeof PresetRefusal.Type;
