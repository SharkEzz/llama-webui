import type { QualityItemStatus } from '@llama-webui/shared';
import { answerLinePattern, normalizeReply } from '@llama-webui/shared';

/** A fence of a code block. */
const FENCE = /^\s*(```|~~~)/;
/** A line in a block: indented, or a list item, a quote, a table row. */
const NESTED = /^(\s+|[-*+]\s|\d+[.)]\s|>|\|)/;

/**
 * A reply cut around the line of its last answer the grader reads (`Answer: X`, once normalised as the grader does), so
 * the page can highlight it (in place when `standalone`); null when it has none.
 */
export function splitAtAnswer(
  content: string,
): { before: string; line: string; after: string; standalone: boolean } | null {
  const lines = content.split('\n');
  const at = lines.findLastIndex((line) => answerLinePattern().test(normalizeReply(line)));
  if (at === -1) return null;
  const before = lines.slice(0, at).join('\n');
  const after = lines.slice(at + 1).join('\n');
  const line = lines[at] ?? '';
  // Inside a fence (an odd number of fences above it), a list, a quote or a table, or indented: rendered apart, the
  // block around it would break.
  const fences = lines.slice(0, at).filter((l) => FENCE.test(l)).length;
  return {
    before: at === 0 ? '' : `${before}\n`,
    line,
    after: at === lines.length - 1 ? '' : `\n${after}`,
    standalone: fences % 2 === 0 && !NESTED.test(line),
  };
}

/** What a reply's header says, from the item's outcome: the stored text may have lost the line the grader read. */
export function replyLabel(content: string, status: QualityItemStatus): string {
  if (content === '') return 'No reply';
  if (status === 'error') return 'Request failed';
  if (status === 'unparsed') return 'No answer line the grader could read';
  if (status === 'truncated') return 'Cut by max tokens';
  return 'Reply';
}
