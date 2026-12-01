import { CACHE_TYPES, FitVerdict } from '@llama-webui/shared';
import { Array as Arr, Record as Rec, Result, Schema, SchemaAST } from 'effect';
import { BOOLEAN, listOf, NUMBER, optional, STRING, symbols, type Type } from './types.ts';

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
const EstimateView = Schema.Struct({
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
});
export type PresetContext = typeof PresetContext.Type;
export type EstimateView = PresetContext['estimate'];
/** The context before the estimate: what the objective reads. */
export type Stage1Context = Omit<PresetContext, 'estimate'>;

/** The roots of the run, read by the score only: the two last unknown on some runs. */
export const RUN_ROOTS = ['pp', 'tg', 'ctx', 'vramPeakMib', 'draftAcceptPct'] as const;

/** The stage of each root: the machine and the model 1, the estimate 2, the run 3 (a literal is 0). */
export const ROOT_STAGES: Readonly<Record<string, Stage>> = {
  devices: 1,
  gpus: 1,
  cpu: 1,
  ram: 1,
  model: 1,
  software: 1,
  estimate: 2,
  pp: 3,
  tg: 3,
  ctx: 3,
  vramPeakMib: 3,
  draftAcceptPct: 3,
};
export type Stage = 0 | 1 | 2 | 3;

/**
 * The type of a value of the schema `ast`: a string, a number, a boolean, a union of string literals (symbols), a
 * type or null (optional), an array (list) or a struct (record). Any other node is a mistake of `PresetContext`, not
 * of a preset: it throws.
 */
export const typeOfSchema = (ast: SchemaAST.AST): Type => {
  if (SchemaAST.isString(ast)) return STRING;
  if (SchemaAST.isNumber(ast)) return NUMBER;
  if (SchemaAST.isBoolean(ast)) return BOOLEAN;
  if (SchemaAST.isUnion(ast)) {
    const known = Arr.filter(ast.types, (t) => !SchemaAST.isNull(t));
    const [only] = known;
    if (known.length < ast.types.length && known.length === 1 && only !== undefined) {
      return optional(typeOfSchema(only));
    }
    const names = Arr.filterMap(ast.types, (t) =>
      SchemaAST.isLiteral(t) && typeof t.literal === 'string' ? Result.succeed(t.literal) : Result.failVoid,
    );
    if (names.length === ast.types.length) return symbols(names);
  }
  if (SchemaAST.isArrays(ast) && ast.elements.length === 0 && ast.rest.length === 1 && ast.rest[0] !== undefined) {
    return listOf(typeOfSchema(ast.rest[0]));
  }
  if (SchemaAST.isObjects(ast)) {
    return {
      _tag: 'Record',
      fields: Rec.fromEntries(Arr.map(ast.propertySignatures, (p) => [String(p.name), typeOfSchema(p.type)])),
    };
  }
  throw new Error(`the preset context has a ${ast._tag} the language has no type for`);
};
