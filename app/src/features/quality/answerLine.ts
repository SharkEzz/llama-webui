import { answerLinePattern, normalizeReply } from '@llama-webui/shared';

/**
 * A reply cut around the line of its last answer the grader reads (`Answer: X`, once normalised as the grader does), so
 * the page can highlight it; null when it has none.
 */
export function splitAtAnswer(content: string): { before: string; line: string; after: string } | null {
  const lines = content.split('\n');
  const at = lines.findLastIndex((line) => answerLinePattern().test(normalizeReply(line)));
  if (at === -1) return null;
  const before = lines.slice(0, at).join('\n');
  const after = lines.slice(at + 1).join('\n');
  return {
    before: at === 0 ? '' : `${before}\n`,
    line: lines[at] ?? '',
    after: at === lines.length - 1 ? '' : `\n${after}`,
  };
}
