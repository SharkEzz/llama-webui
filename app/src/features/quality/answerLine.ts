const ANSWER = /Answer[ \t]*:/gi;

/**
 * A reply cut around the line of its last `Answer:` (the one the grader reads), so the page can highlight it; null
 * when it has none.
 */
export function splitAtAnswer(content: string): { before: string; line: string; after: string } | null {
  const last = Array.from(content.matchAll(ANSWER)).at(-1);
  if (last === undefined) return null;
  const start = content.lastIndexOf('\n', last.index) + 1;
  const newline = content.indexOf('\n', last.index);
  const end = newline === -1 ? content.length : newline;
  return { before: content.slice(0, start), line: content.slice(start, end), after: content.slice(end) };
}
