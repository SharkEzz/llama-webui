// The schemas the preset language (`@llama-webui/presets`) shares with the API: its diagnostics, what a preset asks
// of the estimator and what a sweep keeps of its preset.
import { pipe, Schema, String as Str } from 'effect';
import { BenchParams } from './bench.ts';
import { Estimate } from './tuning.ts';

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

/** Where a preset comes from: shipped with the app, written here, or imported from a file. */
export const PRESET_ORIGINS = ['shipped', 'local', 'file'] as const;

const Names = Schema.Array(Schema.String);

/** A preset as the API gives it: its source and what compiling it tells. */
export const Preset = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
  origin: Schema.Literals(PRESET_ORIGINS),
  dynamic: Schema.Boolean,
  reads: Names,
  emits: Schema.Struct({ pins: Names, flags: Names, env: Names, sweeps: Names }),
  /** Not empty with an error: the stored source no longer compiles, the preset cannot be used until it is fixed. */
  diagnostics: Schema.Array(Diagnostic),
  /** Null for a shipped preset. */
  updatedAt: Schema.NullOr(Schema.Int),
}).annotate({
  identifier: 'Preset',
  description:
    'A tuning preset: its slug (its reference, fixed at creation), its name, description and source, where it comes from (shipped, local or an imported file), whether its objective, pins, flags or variables read the machine or the model (dynamic), the roots it reads, the names of what it sets, the diagnostics of its source (an error makes it unusable until fixed) and when it last changed (null for a shipped one).',
});
export type Preset = typeof Preset.Type;

/** The source of a preset, at most `PRESET_SOURCE_MAX` characters. */
export const PresetInput = Schema.Struct({
  source: Schema.String.annotate({ message: 'expected a string' })
    .check(Schema.isMaxLength(PRESET_SOURCE_MAX, { message: `a preset is at most ${PRESET_SOURCE_MAX} characters` }))
    .annotate({
      description: `The source of the preset in the preset language, at most ${PRESET_SOURCE_MAX} characters.`,
    }),
}).annotate({
  identifier: 'PresetInput',
  description: 'The source of a preset to create, import or replace; its name comes from its `preset` statement.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type PresetInput = typeof PresetInput.Type;

/** A preset resolved on a machine and a model: each part null when it failed, its errors in `diagnostics`. */
export const PresetEvaluation = Schema.Struct({
  /** The compiler's diagnostics, then the errors of each resolution, in source order, none twice. */
  diagnostics: Schema.Array(Diagnostic),
  /** Only for a preset held to the allow-list. */
  refusals: Schema.Array(PresetRefusal),
  objective: Schema.NullOr(Objective),
  pins: Schema.NullOr(BenchParams),
  /** Null unless the objective, the pins, the flags, the variables and the search space all resolved. */
  estimate: Schema.NullOr(Estimate),
  /** The score a sweep would keep. */
  score: Schema.NullOr(Schema.String),
}).annotate({
  identifier: 'PresetEvaluation',
  description:
    'A preset resolved on this machine and a model: its diagnostics and refusals, then what resolved (the objective, the pins, the estimate with what the preset sets, the score a sweep would keep), each null when it failed.',
});
export type PresetEvaluation = typeof PresetEvaluation.Type;

const SLUG_MAX = 48;

/**
 * `Coding agent` → `coding-agent`: accents dropped (NFKD without its combining marks), lower case, each run of other
 * characters a `-`, cut at 48 characters, no `-` at either end, `preset` when nothing is left.
 */
export const slugOf = (name: string): string => {
  const slug = pipe(
    name,
    Str.normalize('NFKD'),
    Str.replaceAll(/\p{M}/gu, ''),
    Str.toLowerCase,
    Str.replaceAll(/[^a-z0-9]+/g, '-'),
    Str.slice(0, SLUG_MAX),
    Str.replaceAll(/^-+|-+$/g, ''),
  );
  return Str.isEmpty(slug) ? 'preset' : slug;
};
