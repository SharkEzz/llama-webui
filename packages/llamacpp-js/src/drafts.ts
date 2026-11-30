/**
 * Draft models for speculative decoding. llama.cpp pairs a draft with its model by its name
 * (common/download.cpp: `mtp-`, `dflash-`, `eagle3-`, `dspark-`): a draft's header says the same as a full model's
 * (an MTP head has the model's architecture, block count and `nextn` tensors, only fewer blocks), so the file name is
 * the rule. llama.cpp searches the whole path; here only the base name counts, at its start or after a separator, so
 * that a folder named `mtp-heads/` does not turn its files into drafts.
 */
import type { FlagCatalog } from './flags.ts';

/** In the order llama.cpp infers a type (common/arg.cpp): the first that matches wins. */
export const DRAFT_TYPES = ['mtp', 'dspark', 'dflash', 'eagle3'] as const;
export type DraftType = (typeof DRAFT_TYPES)[number];

/** The draft type a GGUF's name announces (its base name, any case, `<type>-` at the start or after `-`, `_`, `.`). */
export function draftTypeOf(file: string): DraftType | null {
  const base = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1).toLowerCase();
  // A projector is a projector first, whatever else its name holds.
  if (base.includes('mmproj')) return null;
  for (const type of DRAFT_TYPES) {
    const prefix = `${type}-`;
    for (let i = base.indexOf(prefix); i !== -1; i = base.indexOf(prefix, i + 1))
      if (i === 0 || '-_.'.includes(base[i - 1]!)) return type;
  }
  return null;
}

/** The `--spec-type` a draft file calls for: `draft-<type>`, `draft-simple` for a regular model. */
export function specTypeFor(draft: DraftType | null): string {
  return draft === null ? 'draft-simple' : `draft-${draft}`;
}

/** The types the installed llama-server lists for `--spec-type`, without `none`; empty when it has no such flag. */
export function specTypeChoices(catalog: FlagCatalog): string[] {
  const value = catalog.byName.get('--spec-type')?.value;
  if (value === undefined) return [];
  return value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t) && t !== 'none');
}
