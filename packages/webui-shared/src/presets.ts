// The schemas the preset language (`@llama-webui/presets`) shares with the API: its diagnostics, what a preset asks
// of the estimator and what a sweep keeps of its preset.
import { pipe, Schema, String as Str, Struct } from 'effect';
import { BenchParams, CACHE_TYPES } from './bench.ts';
import { Estimate, EstimateRequest, FitVerdict } from './tuning.ts';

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

/** What a device is to the estimator: a card of its own, the same card seen by a second backend, an iGPU, the host. */
export const DEVICE_ROLES = ['gpu', 'duplicate', 'integrated', 'host'] as const;

const Device = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  backend: Schema.String,
  totalMib: Schema.Finite,
  freeMib: Schema.Finite,
  /** 0 when unknown. */
  otherUsedMib: Schema.Finite,
  /** What the estimator may place on the device. */
  budgetMib: Schema.Finite,
  role: Schema.Literals(DEVICE_ROLES),
  /**
   * The card's PCIe link, from the monitor: its generation and width as it runs when the context is read, and the
   * highest generation it reaches (an idle card lowers its generation, not its width: the speed of a link is
   * `pcieGenMax`, its lanes `pcieWidth`). Null when it does not read the card.
   */
  pcieGen: Schema.NullOr(Schema.Finite),
  pcieWidth: Schema.NullOr(Schema.Finite),
  pcieGenMax: Schema.NullOr(Schema.Finite),
  /** Whether the driver allows peer-to-peer with every other card: null when the monitor does not tell. */
  p2p: Schema.NullOr(Schema.Boolean),
});

/** What the estimate chose, each field as it sets a flag: 0 (and `dev` `[]`) when the flags do not set it. */
export const EstimateView = Schema.Struct({
  ok: Schema.Boolean,
  ctx: Schema.Finite,
  ncmoe: Schema.Finite,
  ub: Schema.Finite,
  t: Schema.Finite,
  b: Schema.Finite,
  ramOverflowBytes: Schema.Finite,
  kv: Schema.Literals(CACHE_TYPES),
  dev: Schema.Array(Schema.String),
  verdict: FitVerdict,
});
export type EstimateView = typeof EstimateView.Type;

/**
 * What a preset reads: the machine (`devices`, `gpus`, `cpu`, `ram`), the model and the estimate. The checker's types
 * come from this Schema (`typeOfSchema`); every memory size has its unit in its name.
 */
export const PresetContext = Schema.Struct({
  devices: Schema.Array(Device),
  /** The devices whose role is `gpu`, in the same order. */
  gpus: Schema.Array(Device),
  cpu: Schema.Struct({
    model: Schema.String,
    physicalCores: Schema.Finite,
    logicalThreads: Schema.Finite,
    numaNodes: Schema.Finite,
    flags: Schema.Array(Schema.String),
  }),
  ram: Schema.Struct({ totalBytes: Schema.Finite, availableBytes: Schema.Finite }),
  model: Schema.Struct({
    name: Schema.String,
    arch: Schema.String,
    quant: Schema.String,
    params: Schema.Finite,
    fileBytes: Schema.Finite,
    contextLength: Schema.Finite,
    blockCount: Schema.Finite,
    embeddingLength: Schema.Finite,
    vocabSize: Schema.Finite,
    expertCount: Schema.Finite,
    expertUsedCount: Schema.Finite,
    nextnLayers: Schema.Finite,
    moe: Schema.Boolean,
    recurrent: Schema.Boolean,
    /** The shape of its attention, what its KV cache takes (`kvBytes`): null when the GGUF does not say. */
    headCount: Schema.Finite,
    headCountKv: Schema.Array(Schema.Finite),
    keyLength: Schema.Finite,
    valueLength: Schema.Finite,
    fullAttentionInterval: Schema.NullOr(Schema.Finite),
    slidingWindow: Schema.NullOr(Schema.Finite),
    swaPattern: Schema.NullOr(Schema.Finite),
  }),
  /**
   * The configured llama.cpp and llama-webui: llama.cpp's build number and commit (null when its `--version` cannot be
   * read), the distinct backends of the devices in their order, every name of every flag of its `--help` (none when
   * it cannot be read), llama-webui's version.
   */
  software: Schema.Struct({
    build: Schema.NullOr(Schema.Finite),
    commit: Schema.NullOr(Schema.String),
    backends: Schema.Array(Schema.String),
    flags: Schema.Array(Schema.String),
    version: Schema.String,
  }),
  estimate: EstimateView,
}).annotate({
  identifier: 'PresetContext',
  description:
    'What a preset reads: the devices (with their role, budget and PCIe link), the cards among them, the CPU, the RAM, the model, the configured llama.cpp and llama-webui, and what the estimate chose.',
});
export type PresetContext = typeof PresetContext.Type;

/** What a preset reads before the estimate: its objective and its pins read nothing else. */
export const PresetMachine = PresetContext.mapFields(Struct.omit(['estimate'])).annotate({
  identifier: 'PresetMachine',
  description:
    'What a preset reads before the estimate, on this machine and a model: the devices, the cards, the CPU, the RAM, the model and the configured llama.cpp and llama-webui.',
});
export type PresetMachine = typeof PresetMachine.Type;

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
  machine: PresetMachine.annotate({
    description: 'The machine and the model this evaluation read, also when the source does not compile.',
  }),
  around: Schema.NullOr(EstimateView).annotate({
    description:
      'What the estimate chose, as a preset reads it, around which the flags, the variables and the search space were evaluated: kept when they fail, null when the objective or the pins do not resolve.',
  }),
}).annotate({
  identifier: 'PresetEvaluation',
  description:
    'A preset resolved on this machine and a model: its diagnostics and refusals, then what resolved (the objective, the pins, the estimate with what the preset sets, the score a sweep would keep), each null when it failed, and the machine and the estimate it read.',
});
export type PresetEvaluation = typeof PresetEvaluation.Type;

/** A source to evaluate on this machine and a model, nothing written. */
export const PresetEvaluateRequest = Schema.Struct({
  source: PresetInput.fields.source,
  /** Held to the allow-list, as an imported preset is. */
  held: Schema.optionalKey(Schema.Boolean),
  modelPath: EstimateRequest.fields.modelPath,
  mmprojPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  draftPath: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  pinned: Schema.optionalKey(BenchParams),
}).annotate({
  identifier: 'PresetEvaluateRequest',
  description:
    'A preset source to evaluate on this machine and a model (with its projector and draft model), held to the allow-list of imported presets when `held` is true, under the parameters the user pins.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type PresetEvaluateRequest = typeof PresetEvaluateRequest.Type;

/** The hosts a preset is fetched from, in this first version: a raw GitHub file and a gist. */
const PRESET_HOSTS: ReadonlySet<string> = new Set(['raw.githubusercontent.com', 'gist.githubusercontent.com']);

/** The longest address a preset is fetched from. */
export const PRESET_URL_MAX = 2048;

/**
 * A raw GitHub or gist link, pasted as is: `https:`, host `raw.githubusercontent.com` or `gist.githubusercontent.com`,
 * no user and no port. Nothing is rewritten: a `github.com/…/blob/…` page is not one.
 */
export const isPresetUrl = (url: string): boolean => {
  const parsed = URL.parse(url);
  return (
    parsed?.protocol === 'https:' &&
    PRESET_HOSTS.has(parsed.hostname) &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
};

/** Why a link is refused: the browser and the server say the same. */
export const PRESET_URL_REFUSED =
  'Invalid URL: expected a raw GitHub or gist link (https://raw.githubusercontent.com/… or https://gist.githubusercontent.com/…)';

/** The address of a preset to fetch: a raw GitHub or gist link. */
export const PresetFetchRequest = Schema.Struct({
  url: Schema.String.annotate({ message: 'expected a string' })
    .check(Schema.isMaxLength(PRESET_URL_MAX, { message: `a URL is at most ${PRESET_URL_MAX} characters` }))
    .check(Schema.makeFilter((url: string) => isPresetUrl(url) || PRESET_URL_REFUSED))
    .annotate({
      description: `A raw GitHub or gist link (\`https://raw.githubusercontent.com/…\` or \`https://gist.githubusercontent.com/…\`), pasted as is, at most ${PRESET_URL_MAX} characters.`,
    }),
}).annotate({
  identifier: 'PresetFetchRequest',
  description: 'The address of a preset file to fetch for review.',
  message: 'Expected object',
  messageUnexpectedKey: 'unknown key',
});
export type PresetFetchRequest = typeof PresetFetchRequest.Type;

/** What a fetch read, for the review: the address read (its redirects followed) and its text, not yet compiled. */
export const PresetFetched = Schema.Struct({
  url: Schema.String.annotate({ description: 'The address read, after its redirects.' }),
  source: Schema.String.annotate({ description: 'The text read, as UTF-8; nothing is checked beyond that.' }),
}).annotate({
  identifier: 'PresetFetched',
  description:
    'A preset file fetched for review: nothing is saved until it is imported (`POST /api/tuning/presets/import`).',
});
export type PresetFetched = typeof PresetFetched.Type;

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
