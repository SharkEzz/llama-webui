import { specTypeIssue } from '@llama-webui/shared';
import { Option } from 'effect';

/** The types of a `--spec-type` text: separated by commas, trimmed, the empty ones left out. */
const typesOf = (text: string): Array<string> =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '');

/** `text` (types separated by commas) with `type` added at the end, or removed when it is there. */
export function toggleSpecType(text: string, type: string): string {
  const types = typesOf(text);
  return (types.includes(type) ? types.filter((t) => t !== type) : [...types, type]).join(',');
}

/** Why `text` is not a spec type, if it is not one; an empty text is none, not an error. */
export const specTypeError = (text: string): string | undefined =>
  text.trim() === '' ? undefined : Option.getOrUndefined(specTypeIssue(text.trim()));
