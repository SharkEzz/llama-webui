import { Array as Arr, String as Str } from 'effect';

/**
 * simple-evals' `normalize_response`: these removals, in this order, each of every occurrence. The grader reads a
 * reply's answer through it, and the web highlights the line the grader read.
 */
const REMOVALS = [
  '**',
  '$\\boxed{',
  '}$',
  '\\$',
  '$\\text{',
  '$',
  '\\mathrm{',
  '\\{',
  '\\text',
  '\\(',
  '\\mathbf{',
  '{',
  '\\boxed',
] as const;

/** A reply as the grader reads it: Markdown bold and LaTeX wrappers removed. */
export const normalizeReply = (content: string): string =>
  Arr.reduce(REMOVALS, content, (text, removal) => Str.replaceAll(removal, '')(text));

/** An answer line, its letter captured: `Answer: C`. A new RegExp each time: a global one keeps its `lastIndex`. */
export const answerLinePattern = (): RegExp => /Answer[ \t]*:[ \t]*\$?([A-J])\$?/gi;
