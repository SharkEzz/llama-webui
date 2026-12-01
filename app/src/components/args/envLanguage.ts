// The environment fields' language for the code editor.
import { toneField } from '@/components/code/tones';
import { envRanges } from './envCode';

/** Keys, `=` and malformed lines coloured. */
export const ENV_CODE = toneField(envRanges);
