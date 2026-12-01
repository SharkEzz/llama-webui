// Environment variables (`KEY=value` per line) as the code editor shows them: pure functions of the text.
import type { CodeDiagnostic, ToneRange } from '@/components/code/ranges';
import { toneField } from '@/components/code/tones';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Each line with its offset in the text. */
const linesOf = (text: string): Array<{ line: string; start: number }> => {
  let start = 0;
  return text.split('\n').map((line) => {
    const at = { line, start };
    start += line.length + 1;
    return at;
  });
};

/** What is wrong with a line, as `parseEnv` says it (without its line number), or null. */
const problemOf = (line: string): string | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const eq = trimmed.indexOf('=');
  if (eq <= 0) return 'expected KEY=value';
  const key = trimmed.slice(0, eq).trim();
  return NAME.test(key) ? null : `invalid variable name “${key}”`;
};

/** KEY in teal, a subdued `=`, the value plain; a malformed line in rose. */
export const envRanges = (text: string): ToneRange[] =>
  linesOf(text).flatMap(({ line, start }): ToneRange[] => {
    if (!line.trim()) return [];
    if (problemOf(line) !== null) return [{ from: start, to: start + line.length, tone: 'envBad' }];
    const eq = line.indexOf('=');
    return [
      { from: start, to: start + eq, tone: 'envKey' },
      { from: start + eq, to: start + eq + 1, tone: 'envEq' },
    ];
  });

/** One error over each malformed line. */
export const envDiagnostics = (text: string): CodeDiagnostic[] =>
  linesOf(text).flatMap(({ line, start }): CodeDiagnostic[] => {
    const message = problemOf(line);
    return message === null ? [] : [{ from: start, to: start + line.length, severity: 'error', message }];
  });

/** The environment fields' language for the code editor: keys, `=` and malformed lines coloured. */
export const ENV_CODE = toneField(envRanges);
