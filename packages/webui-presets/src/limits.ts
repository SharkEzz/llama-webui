import { PRESET_SOURCE_MAX } from '@llama-webui/shared';

/** What a preset may weigh: beyond a limit, a diagnostic. */
export const LIMITS = {
  /** Characters of a source. */
  sourceChars: PRESET_SOURCE_MAX,
  /** Levels of nesting of an expression (parentheses, lists, calls, `if`, `not`, unary minus). */
  depth: 64,
  /** Values of a list. */
  listLength: 1024,
  /** Nodes evaluated by one resolution or one scored run, a builtin counting one more per item it reads or builds. */
  steps: 100_000,
} as const;

/** The largest context and micro-batch the objective accepts, and the memory builtins measure at. */
export const CTX_MAX = 16_777_216;
export const UB_MAX = 65_536;
